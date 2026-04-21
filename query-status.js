const http = require('http');

// 配置参数
const CONFIG = {
  SERVER_URL: process.env.SERVER_URL || 'http://localhost:3000',
  POLL_INTERVAL: process.env.POLL_INTERVAL || 10000, // 查询间隔：10秒
  INCLUDE_METRICS: process.env.INCLUDE_METRICS !== 'false', // 是否包含指标数据
  METRICS_COUNT: process.env.METRICS_COUNT || 5, // 返回的时序数据条数
};

// 辅助函数：发送HTTP GET请求
function sendGetRequest(url) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      headers: {
        'Accept': 'application/json'
      }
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

// 辅助函数：格式化时间差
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

// 函数：查询健康检查
async function checkHealth() {
  try {
    const response = await sendGetRequest(`${CONFIG.SERVER_URL}/health`);
    console.log('\n=== 服务健康检查 ===');
    console.log(`状态: ${response.status}`);
    console.log(`时间: ${response.timestamp}`);
    console.log(`已注册节点数: ${response.totalNodes}`);
    console.log(`配置:`);
    console.log(`  - 节点过期时间: ${response.config.NODE_EXPIRE_TIME / 1000 / 60} 分钟`);
    console.log(`  - 清理检查间隔: ${response.config.CLEANUP_INTERVAL / 1000} 秒`);
    console.log(`  - 时序数据保留: ${response.config.MAX_TIMESERIES_ENTRIES} 条/指标`);
    return true;
  } catch (error) {
    console.error(`\n健康检查失败: ${error.message}`);
    return false;
  }
}

// 函数：查询所有节点状态
async function queryAllNodes() {
  try {
    let url = `${CONFIG.SERVER_URL}/api/status`;
    if (CONFIG.INCLUDE_METRICS) {
      url += `?includeMetrics=true&metricsCount=${CONFIG.METRICS_COUNT}`;
    }
    
    const response = await sendGetRequest(url);
    
    console.log('\n' + '='.repeat(80));
    console.log(`=== 节点状态汇总 (查询时间: ${response.timestamp}) ===`);
    console.log(`总节点数: ${response.totalNodes}`);
    console.log(`过期节点数: ${response.expiredNodes}`);
    console.log('='.repeat(80));
    
    if (response.nodes.length === 0) {
      console.log('\n暂无节点数据');
      return;
    }
    
    // 按状态分类显示
    const activeNodes = response.nodes.filter(n => !n.isExpired);
    const expiredNodes = response.nodes.filter(n => n.isExpired);
    
    if (activeNodes.length > 0) {
      console.log('\n--- 活跃节点 ---');
      activeNodes.forEach(node => {
        printNodeInfo(node);
      });
    }
    
    if (expiredNodes.length > 0) {
      console.log('\n--- 过期节点 (已停止上报) ---');
      expiredNodes.forEach(node => {
        printNodeInfo(node, true);
      });
    }
    
    console.log('\n' + '='.repeat(80));
    
  } catch (error) {
    console.error(`\n查询节点状态失败: ${error.message}`);
  }
}

// 函数：打印单个节点信息
function printNodeInfo(node, isExpired = false) {
  const statusIcon = isExpired ? '❌' : '✅';
  console.log(`\n${statusIcon} 节点: ${node.nodeName} (${node.nodeId})`);
  console.log(`   IP地址: ${node.nodeIp}`);
  console.log(`   最后上报: ${node.lastReportTime} (${formatTimeDiff(node.timeSinceLastReport)}前)`);
  console.log(`   注册时间: ${node.registeredAt}`);
  
  // 显示服务状态
  if (node.status && node.status.services) {
    console.log(`\n   服务状态:`);
    for (const [serviceName, serviceInfo] of Object.entries(node.status.services)) {
      const serviceStatus = serviceInfo.status === 'healthy' ? '✅' : '❌';
      console.log(`     ${serviceStatus} ${serviceName}: ${serviceInfo.status}`);
      if (serviceInfo.uptime) {
        console.log(`        运行时间: ${formatTimeDiff(serviceInfo.uptime)}`);
      }
    }
  }
  
  // 显示指标数据
  if (CONFIG.INCLUDE_METRICS && node.metrics) {
    console.log(`\n   指标数据 (最近${CONFIG.METRICS_COUNT}条):`);
    for (const [metricName, metricData] of Object.entries(node.metrics)) {
      console.log(`\n     📊 ${metricName}:`);
      console.log(`        最新值: ${metricData.latest}`);
      
      if (metricData.timeseries && metricData.timeseries.length > 0) {
        console.log(`        时序数据:`);
        metricData.timeseries.forEach((point, index) => {
          console.log(`          [${index + 1}] ${point.timestamp}: ${point.value}`);
        });
      }
    }
  }
}

// 函数：查询单个节点详细状态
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
    } else {
      console.error(`\n查询节点状态失败: ${error.message}`);
    }
  }
}

// 主函数：处理命令行参数
async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  
  // 检查服务是否可用
  const isHealthy = await checkHealth();
  if (!isHealthy && command !== 'health') {
    console.error('\n服务不可用，请先启动状态汇聚服务');
    console.error('启动命令: npm start');
    process.exit(1);
  }
  
  switch (command) {
    case 'health':
      // 已经执行过健康检查
      break;
      
    case 'list':
      await queryAllNodes();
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
      console.log('\n进入监控模式，每10秒刷新一次状态 (按 Ctrl+C 退出)');
      // 立即执行一次
      await queryAllNodes();
      // 然后定时执行
      setInterval(async () => {
        await queryAllNodes();
      }, CONFIG.POLL_INTERVAL);
      break;
      
    default:
      console.log('\n=== 状态查询测试脚本 ===');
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
      console.log('\n示例:');
      console.log('  node query-status.js list');
      console.log('  node query-status.js node dev-machine-01');
      console.log('  INCLUDE_METRICS=true METRICS_COUNT=10 node query-status.js list');
      console.log('');
  }
}

// 优雅关闭
process.on('SIGINT', () => {
  console.log('\n\n收到 SIGINT 信号，退出程序');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n\n收到 SIGTERM 信号，退出程序');
  process.exit(0);
});

// 启动程序
main().catch(error => {
  console.error('程序运行失败:', error);
  process.exit(1);
});
