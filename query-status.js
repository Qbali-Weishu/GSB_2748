const http = require('http');
const crypto = require('crypto');

const CONFIG = {
  SERVER_URL: process.env.SERVER_URL || 'http://localhost:3000',
  POLL_INTERVAL: parseInt(process.env.POLL_INTERVAL) || 10000,
  INCLUDE_METRICS: process.env.INCLUDE_METRICS !== 'false',
  METRICS_COUNT: parseInt(process.env.METRICS_COUNT) || 5,
  WATCH_ONLY_DIFF: process.env.WATCH_ONLY_DIFF !== 'false',
  API_TOKEN: process.env.API_TOKEN || 'my-secret-token-2024',
  ENABLE_AUTH: process.env.ENABLE_AUTH !== 'false',
};

let lastWatchHash = null;
let lastWatchData = null;

function sendGetRequest(url) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    
    const headers = {
      'Accept': 'application/json'
    };
    
    if (CONFIG.ENABLE_AUTH && CONFIG.API_TOKEN) {
      headers['Authorization'] = `Bearer ${CONFIG.API_TOKEN}`;
    }
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      headers: headers
    };
    
    const req = http.request(options, (res) => {
      let responseBody = '';
      
      res.on('data', (chunk) => {
        responseBody += chunk;
      });
      
      res.on('end', () => {
        try {
          const response = JSON.parse(responseBody);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(response);
          } else {
            reject(new Error(`请求失败，状态码: ${res.statusCode}, 响应: ${responseBody}`));
          }
        } catch (error) {
          reject(new Error(`解析响应失败: ${error.message}`));
        }
      });
    });
    
    req.on('error', (error) => {
      reject(new Error(`请求失败: ${error.message}`));
    });
    
    req.end();
  });
}

function formatTimeDiff(seconds) {
  if (seconds < 60) {
    return `${seconds}秒`;
  } else if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  } else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours}时${minutes}分`;
  }
}

function calculateHash(data) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(data, Object.keys(data).sort()))
    .digest('hex');
}

function findDifferences(oldData, newData) {
  const diffs = {
    addedNodes: [],
    removedNodes: [],
    updatedNodes: [],
    statusChanges: [],
    metricChanges: []
  };
  
  if (!oldData || !oldData.nodes) {
    return { ...diffs, firstRun: true };
  }
  
  const oldNodesMap = new Map(oldData.nodes.map(n => [n.nodeId, n]));
  const newNodesMap = new Map(newData.nodes.map(n => [n.nodeId, n]));
  
  for (const nodeId of newNodesMap.keys()) {
    if (!oldNodesMap.has(nodeId)) {
      diffs.addedNodes.push(nodeId);
    }
  }
  
  for (const nodeId of oldNodesMap.keys()) {
    if (!newNodesMap.has(nodeId)) {
      diffs.removedNodes.push(nodeId);
    }
  }
  
  for (const [nodeId, newNode] of newNodesMap.entries()) {
    const oldNode = oldNodesMap.get(nodeId);
    if (!oldNode) continue;
    
    const nodeDiffs = { nodeId, changes: [] };
    
    if (oldNode.isExpired !== newNode.isExpired) {
      nodeDiffs.changes.push({
        field: 'isExpired',
        old: oldNode.isExpired,
        new: newNode.isExpired
      });
      diffs.statusChanges.push({
        nodeId,
        nodeName: newNode.nodeName,
        from: oldNode.isExpired ? '过期' : '活跃',
        to: newNode.isExpired ? '过期' : '活跃'
      });
    }
    
    if (oldNode.services && newNode.services) {
      const oldServices = oldNode.status?.services || {};
      const newServices = newNode.status?.services || {};
      
      for (const [serviceName, newService] of Object.entries(newServices)) {
        const oldService = oldServices[serviceName];
        if (oldService && oldService.status !== newService.status) {
          diffs.statusChanges.push({
            nodeId,
            nodeName: newNode.nodeName,
            service: serviceName,
            from: oldService.status,
            to: newService.status
          });
        }
      }
    }
    
    if (nodeDiffs.changes.length > 0) {
      diffs.updatedNodes.push(nodeDiffs);
    }
  }
  
  diffs.hasChanges = 
    diffs.addedNodes.length > 0 || 
    diffs.removedNodes.length > 0 || 
    diffs.statusChanges.length > 0 ||
    diffs.updatedNodes.length > 0;
  
  return diffs;
}

async function checkHealth() {
  try {
    const response = await sendGetRequest(`${CONFIG.SERVER_URL}/health`);
    console.log('\n' + '='.repeat(60));
    console.log('=== 服务健康检查 ===');
    console.log('='.repeat(60));
    console.log(`状态: ${response.status}`);
    console.log(`时间: ${response.timestamp}`);
    console.log(`已注册节点数: ${response.totalNodes}`);
    console.log(`活跃节点数: ${response.activeNodes}`);
    console.log('\n配置:');
    console.log(`  - 节点过期时间: ${response.config.nodeExpireTimeMinutes} 分钟`);
    console.log(`  - 清理检查间隔: ${response.config.cleanupIntervalSeconds} 秒`);
    console.log(`  - 时序数据保留: ${response.config.maxTimeseriesEntries} 条/指标`);
    console.log(`  - 单节点指标上限: ${response.config.maxMetricsPerNode} 个`);
    console.log(`  - 代理信任模式: ${response.config.trustProxy ? '开启' : '关闭'}`);
    console.log(`  - API认证: ${response.config.enableAuth ? '开启' : '关闭'}`);
    console.log(`  - 频率限制: ${response.config.rateLimitMaxRequests} 次/${response.config.rateLimitWindowSeconds} 秒`);
    console.log(`  - 数据持久化: ${response.config.persistenceEnabled ? '开启' : '关闭'}`);
    console.log(`  - 持久化文件: ${response.config.persistenceFile}`);
    console.log('='.repeat(60));
    return true;
  } catch (error) {
    console.error(`\n健康检查失败: ${error.message}`);
    return false;
  }
}

function printNodeInfo(node, isExpired = false, prefix = '') {
  const statusIcon = isExpired ? '❌' : '✅';
  console.log(`${prefix}${statusIcon} 节点: ${node.nodeName} (${node.nodeId})`);
  console.log(`${prefix}   IP地址: ${node.nodeIp}`);
  console.log(`${prefix}   最后上报: ${node.lastReportTime} (${formatTimeDiff(node.timeSinceLastReport)}前)`);
  console.log(`${prefix}   指标数量: ${node.metricsCount || 0} 个`);
  
  if (node.status && node.status.services) {
    console.log(`${prefix}\n   服务状态:`);
    for (const [serviceName, serviceInfo] of Object.entries(node.status.services)) {
      const serviceStatus = serviceInfo.status === 'healthy' ? '✅' : '❌';
      console.log(`${prefix}     ${serviceStatus} ${serviceName}: ${serviceInfo.status}`);
      if (serviceInfo.uptime) {
        console.log(`${prefix}        运行时间: ${formatTimeDiff(serviceInfo.uptime)}`);
      }
    }
  }
  
  if (CONFIG.INCLUDE_METRICS && node.metrics) {
    console.log(`${prefix}\n   指标数据 (最近${CONFIG.METRICS_COUNT}条):`);
    for (const [metricName, metricData] of Object.entries(node.metrics)) {
      console.log(`${prefix}\n     📊 ${metricName}:`);
      console.log(`${prefix}        最新值: ${metricData.latest}`);
      
      if (metricData.timeseries && metricData.timeseries.length > 0) {
        console.log(`${prefix}        时序数据:`);
        metricData.timeseries.forEach((point, index) => {
          console.log(`${prefix}          [${index + 1}] ${point.timestamp}: ${point.value}`);
        });
      }
    }
  }
}

async function queryAllNodes(showDiffOnly = false) {
  try {
    let url = `${CONFIG.SERVER_URL}/api/status`;
    if (CONFIG.INCLUDE_METRICS) {
      url += `?includeMetrics=true&metricsCount=${CONFIG.METRICS_COUNT}`;
    }
    
    const response = await sendGetRequest(url);
    const currentHash = calculateHash(response);
    
    if (showDiffOnly && lastWatchHash !== null) {
      const diffs = findDifferences(lastWatchData, response);
      
      if (!diffs.hasChanges && !diffs.firstRun) {
        return { response, hasChanges: false };
      }
      
      printDifferences(diffs, response);
      lastWatchHash = currentHash;
      lastWatchData = response;
      return { response, hasChanges: true };
    }
    
    lastWatchHash = currentHash;
    lastWatchData = response;
    
    console.log('\n' + '='.repeat(80));
    console.log(`=== 节点状态汇总 (查询时间: ${response.timestamp}) ===`);
    console.log(`总节点数: ${response.totalNodes}`);
    console.log(`活跃节点数: ${response.activeNodes}`);
    console.log(`过期节点数: ${response.expiredNodes}`);
    console.log('='.repeat(80));
    
    if (response.nodes.length === 0) {
      console.log('\n暂无节点数据');
      return { response, hasChanges: true };
    }
    
    const activeNodes = response.nodes.filter(n => !n.isExpired);
    const expiredNodes = response.nodes.filter(n => n.isExpired);
    
    if (activeNodes.length > 0) {
      console.log('\n--- 活跃节点 ---');
      activeNodes.forEach(node => {
        printNodeInfo(node);
        console.log('');
      });
    }
    
    if (expiredNodes.length > 0) {
      console.log('\n--- 过期节点 (已停止上报，待清理) ---');
      expiredNodes.forEach(node => {
        printNodeInfo(node, true);
        console.log('');
      });
    }
    
    console.log('='.repeat(80));
    
    return { response, hasChanges: true };
    
  } catch (error) {
    console.error(`\n查询节点状态失败: ${error.message}`);
    return { response: null, hasChanges: false };
  }
}

function printDifferences(diffs, response) {
  console.log('\n' + '='.repeat(80));
  console.log(`=== 状态变化 (${new Date().toISOString()}) ===`);
  console.log(`总节点数: ${response.totalNodes} | 活跃: ${response.activeNodes} | 过期: ${response.expiredNodes}`);
  console.log('='.repeat(80));
  
  if (diffs.firstRun) {
    console.log('\n📋 首次运行，显示所有节点:');
    response.nodes.forEach(node => {
      const statusIcon = node.isExpired ? '❌' : '✅';
      console.log(`   ${statusIcon} ${node.nodeName} (${node.nodeId}) - ${node.isExpired ? '过期' : '活跃'}`);
    });
    return;
  }
  
  let hasChanges = false;
  
  if (diffs.addedNodes.length > 0) {
    hasChanges = true;
    console.log('\n🆕 新增节点:');
    diffs.addedNodes.forEach(nodeId => {
      const node = response.nodes.find(n => n.nodeId === nodeId);
      if (node) {
        console.log(`   ✅ ${node.nodeName} (${nodeId})`);
      }
    });
  }
  
  if (diffs.removedNodes.length > 0) {
    hasChanges = true;
    console.log('\n🗑️  移除节点 (已过期被清理):');
    diffs.removedNodes.forEach(nodeId => {
      console.log(`   ❌ ${nodeId}`);
    });
  }
  
  if (diffs.statusChanges.length > 0) {
    hasChanges = true;
    console.log('\n🔄 状态变化:');
    diffs.statusChanges.forEach(change => {
      if (change.service) {
        console.log(`   🔄 ${change.nodeName} - ${change.service}: ${change.from} → ${change.to}`);
      } else {
        console.log(`   🔄 ${change.nodeName}: ${change.from} → ${change.to}`);
      }
    });
  }
  
  if (!hasChanges) {
    console.log('\n📋 无状态变化');
  }
  
  console.log('='.repeat(80));
}

async function querySingleNode(nodeId) {
  try {
    const url = `${CONFIG.SERVER_URL}/api/status/${nodeId}?metricsCount=${CONFIG.METRICS_COUNT}`;
    const response = await sendGetRequest(url);
    
    console.log('\n' + '='.repeat(80));
    console.log(`=== 节点详细状态 (${nodeId}) ===`);
    console.log('='.repeat(80));
    
    printNodeInfo(response.node, response.node.isExpired);
    
    console.log('\n' + '='.repeat(80));
    
  } catch (error) {
    if (error.message.includes('404')) {
      console.error(`\n节点不存在: ${nodeId}`);
    } else if (error.message.includes('401') || error.message.includes('403')) {
      console.error(`\n认证失败: ${error.message}`);
    } else {
      console.error(`\n查询节点状态失败: ${error.message}`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  
  const isHealthy = await checkHealth();
  if (!isHealthy && command !== 'health') {
    console.error('\n服务不可用，请先启动状态汇聚服务');
    console.error('启动命令: npm start');
    process.exit(1);
  }
  
  switch (command) {
    case 'health':
      break;
      
    case 'list':
      await queryAllNodes(false);
      break;
      
    case 'node':
      if (args.length < 2) {
        console.error('\n错误: 请指定节点ID');
        console.error('用法: node query-status.js node <nodeId>');
        process.exit(1);
      }
      await querySingleNode(args[1]);
      break;
      
    case 'watch':
      console.log('\n' + '='.repeat(60));
      console.log('=== 监控模式已启动 ===');
      console.log('='.repeat(60));
      console.log(`刷新间隔: ${CONFIG.POLL_INTERVAL / 1000} 秒`);
      console.log(`仅显示差异: ${CONFIG.WATCH_ONLY_DIFF ? '开启' : '关闭'}`);
      console.log(`按 Ctrl+C 退出`);
      console.log('='.repeat(60));
      
      lastWatchHash = null;
      lastWatchData = null;
      
      await queryAllNodes(CONFIG.WATCH_ONLY_DIFF);
      
      setInterval(async () => {
        await queryAllNodes(CONFIG.WATCH_ONLY_DIFF);
      }, CONFIG.POLL_INTERVAL);
      break;
      
    default:
      console.log('\n' + '='.repeat(60));
      console.log('=== 状态查询测试脚本 ===');
      console.log('='.repeat(60));
      console.log('\n用法:');
      console.log('  node query-status.js health          - 检查服务健康状态');
      console.log('  node query-status.js list            - 列出所有节点状态');
      console.log('  node query-status.js node <nodeId>   - 查询单个节点详细状态');
      console.log('  node query-status.js watch           - 持续监控所有节点状态');
      console.log('\n环境变量配置:');
      console.log('  SERVER_URL      - 服务地址 (默认: http://localhost:3000)');
      console.log('  INCLUDE_METRICS - 是否包含指标数据 (默认: true)');
      console.log('  METRICS_COUNT   - 返回的时序数据条数 (默认: 5)');
      console.log('  POLL_INTERVAL   - 监控模式刷新间隔 (毫秒，默认: 10000)');
      console.log('  WATCH_ONLY_DIFF - 监控模式仅显示差异 (默认: false)');
      console.log('  API_TOKEN       - API认证Token (默认: my-secret-token-2024)');
      console.log('  ENABLE_AUTH     - 是否启用认证 (默认: true)');
      console.log('\n示例:');
      console.log('  node query-status.js list');
      console.log('  node query-status.js node dev-machine-01');
      console.log('  WATCH_ONLY_DIFF=true node query-status.js watch');
      console.log('  API_TOKEN=my-custom-token node query-status.js list');
      console.log('='.repeat(60));
      console.log('');
  }
}

process.on('SIGINT', () => {
  console.log('\n\n收到 SIGINT 信号，退出程序');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n\n收到 SIGTERM 信号，退出程序');
  process.exit(0);
});

main().catch(error => {
  console.error('程序运行失败:', error);
  process.exit(1);
});
