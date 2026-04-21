const http = require('http');

const CONFIG = {
  SERVER_URL: process.env.SERVER_URL || 'http://localhost:3000',
  REPORT_INTERVAL: parseInt(process.env.REPORT_INTERVAL) || 5000,
  STOP_AFTER: process.env.STOP_AFTER ? parseInt(process.env.STOP_AFTER) : null,
  API_TOKEN: process.env.API_TOKEN || 'my-secret-token-2024',
  ENABLE_AUTH: process.env.ENABLE_AUTH !== 'false',
  TEST_INVALID_METRICS: process.env.TEST_INVALID_METRICS === 'true',
};

const NODES_CONFIG = [
  {
    nodeId: 'dev-machine-01',
    nodeName: '开发服务器1',
    nodeIp: '192.168.1.101',
    services: ['api-gateway', 'user-service'],
    stopAfter: null
  },
  {
    nodeId: 'dev-machine-02',
    nodeName: '开发服务器2',
    nodeIp: '192.168.1.102',
    services: ['order-service', 'payment-service'],
    stopAfter: null
  },
  {
    nodeId: 'test-server-01',
    nodeName: '测试服务器1',
    nodeIp: '192.168.1.201',
    services: ['auth-service', 'notification-service'],
    stopAfter: 3
  },
  {
    nodeId: 'test-server-02',
    nodeName: '测试服务器2',
    nodeIp: '192.168.1.202',
    services: ['log-service', 'monitor-service'],
    stopAfter: 5
  }
];

function sendPostRequest(url, data) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const jsonData = JSON.stringify(data);
    
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    
    if (CONFIG.ENABLE_AUTH && CONFIG.API_TOKEN) {
      headers['Authorization'] = `Bearer ${CONFIG.API_TOKEN}`;
    }
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname,
      method: 'POST',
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
    
    req.write(jsonData);
    req.end();
  });
}

function generateMetric(nodeConfig, reportCount) {
  const metrics = {};
  
  metrics.cpu_usage = Math.round((30 + Math.random() * 60) * 100) / 100;
  metrics.memory_usage = Math.round((40 + Math.random() * 45) * 100) / 100;
  metrics.disk_usage = Math.round((50 + Math.random() * 45) * 100) / 100;
  metrics.network_in = Math.round(Math.random() * 100 * 100) / 100;
  metrics.network_out = Math.round(Math.random() * 50 * 100) / 100;
  
  if (CONFIG.TEST_INVALID_METRICS && reportCount === 1) {
    metrics.invalid_string = 'not-a-number';
    metrics.invalid_object = { foo: 'bar' };
    metrics.invalid_infinity = Infinity;
    metrics.invalid_nan = NaN;
    console.log(`[测试] 添加了无效指标用于测试校验功能`);
  }
  
  const status = {
    services: {}
  };
  
  nodeConfig.services.forEach(service => {
    const isHealthy = Math.random() > 0.05;
    status.services[service] = {
      status: isHealthy ? 'healthy' : 'unhealthy',
      uptime: Math.floor(Math.random() * 86400),
      lastRestart: new Date(Date.now() - Math.random() * 7 * 24 * 60 * 60 * 1000).toISOString()
    };
  });
  
  return { metrics, status };
}

async function reportNodeStatus(nodeConfig, reportCount) {
  try {
    const { metrics, status } = generateMetric(nodeConfig, reportCount);
    
    const reportData = {
      nodeId: nodeConfig.nodeId,
      nodeName: nodeConfig.nodeName,
      nodeIp: nodeConfig.nodeIp,
      status: status,
      metrics: metrics
    };
    
    const response = await sendPostRequest(`${CONFIG.SERVER_URL}/api/report`, reportData);
    
    console.log(`[${nodeConfig.nodeId}] 上报成功 (第${reportCount}次): ${response.message}`);
    console.log(`[${nodeConfig.nodeId}]   - CPU: ${metrics.cpu_usage}%, 内存: ${metrics.memory_usage}%`);
    
    if (response.warnings && response.warnings.length > 0) {
      console.log(`[${nodeConfig.nodeId}] ⚠️  警告:`, response.warnings);
    }
    
    if (response.errors && response.errors.length > 0) {
      console.log(`[${nodeConfig.nodeId}] ❌ 错误:`, response.errors);
    }
    
    if (response.details) {
      if (response.details.invalidMetrics) {
        console.log(`[${nodeConfig.nodeId}] 📋 无效指标详情:`, response.details.invalidMetrics);
      }
      if (response.details.skippedMetrics) {
        console.log(`[${nodeConfig.nodeId}] ⏭️  跳过指标详情:`, response.details.skippedMetrics);
      }
    }
    
    return true;
  } catch (error) {
    console.error(`[${nodeConfig.nodeId}] 上报失败: ${error.message}`);
    return false;
  }
}

async function runSimulation() {
  console.log('='.repeat(60));
  console.log('=== 节点模拟上报脚本启动');
  console.log('='.repeat(60));
  console.log(`服务地址: ${CONFIG.SERVER_URL}`);
  console.log(`上报间隔: ${CONFIG.REPORT_INTERVAL}ms`);
  console.log(`API认证: ${CONFIG.ENABLE_AUTH ? '开启' : '关闭'}`);
  console.log(`测试无效指标: ${CONFIG.TEST_INVALID_METRICS ? '开启' : '关闭'}`);
  console.log('\n模拟节点配置:');
  
  NODES_CONFIG.forEach(node => {
    console.log(`  - ${node.nodeId} (${node.nodeName}): ${node.stopAfter ? `运行${node.stopAfter}次后停止` : '持续运行'}`);
  });
  console.log('='.repeat(60));
  console.log('');
  
  const reportCounts = {};
  NODES_CONFIG.forEach(node => {
    reportCounts[node.nodeId] = 0;
  });
  
  const reportAllNodes = async () => {
    const activeNodes = NODES_CONFIG.filter(node => 
      node.stopAfter === null || reportCounts[node.nodeId] < node.stopAfter
    );
    
    if (activeNodes.length === 0) {
      console.log('\n所有节点已停止上报，模拟结束');
      process.exit(0);
    }
    
    console.log('--- 开始新一轮上报 ---');
    
    for (const node of activeNodes) {
      reportCounts[node.nodeId]++;
      await reportNodeStatus(node, reportCounts[node.nodeId]);
      
      if (node.stopAfter !== null && reportCounts[node.nodeId] >= node.stopAfter) {
        console.log(`[${node.nodeId}] 已达到最大上报次数 (${node.stopAfter})，停止上报`);
      }
    }
    
    console.log('--- 本轮上报完成 ---\n');
  };
  
  await reportAllNodes();
  
  setInterval(reportAllNodes, CONFIG.REPORT_INTERVAL);
}

process.on('SIGINT', () => {
  console.log('\n收到 SIGINT 信号，停止模拟');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n收到 SIGTERM 信号，停止模拟');
  process.exit(0);
});

runSimulation().catch(error => {
  console.error('模拟运行失败:', error);
  process.exit(1);
});
