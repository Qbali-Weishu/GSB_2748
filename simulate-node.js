const http = require('http');

// 配置参数
const CONFIG = {
  SERVER_URL: process.env.SERVER_URL || 'http://localhost:3000',
  REPORT_INTERVAL: process.env.REPORT_INTERVAL || 5000, // 上报间隔：5秒
  STOP_AFTER: process.env.STOP_AFTER || null, // 可选：运行指定次数后停止
};

// 模拟节点配置
const NODES_CONFIG = [
  {
    nodeId: 'dev-machine-01',
    nodeName: '开发服务器1',
    nodeIp: '192.168.1.101',
    services: ['api-gateway', 'user-service'],
    stopAfter: null // 持续运行
  },
  {
    nodeId: 'dev-machine-02',
    nodeName: '开发服务器2',
    nodeIp: '192.168.1.102',
    services: ['order-service', 'payment-service'],
    stopAfter: null // 持续运行
  },
  {
    nodeId: 'test-server-01',
    nodeName: '测试服务器1',
    nodeIp: '192.168.1.201',
    services: ['auth-service', 'notification-service'],
    stopAfter: 3 // 运行3次后停止，用于测试过期剔除
  },
  {
    nodeId: 'test-server-02',
    nodeName: '测试服务器2',
    nodeIp: '192.168.1.202',
    services: ['log-service', 'monitor-service'],
    stopAfter: 5 // 运行5次后停止，用于测试过期剔除
  }
];

// 辅助函数：发送HTTP POST请求
function sendPostRequest(url, data) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const jsonData = JSON.stringify(data);
    
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(jsonData)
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
    
    req.write(jsonData);
    req.end();
  });
}

// 辅助函数：生成随机指标值
function generateMetric(nodeConfig) {
  const metrics = {};
  
  // CPU使用率：30%-90% 随机波动
  metrics.cpu_usage = Math.round((30 + Math.random() * 60) * 100) / 100;
  
  // 内存使用率：40%-85% 随机波动
  metrics.memory_usage = Math.round((40 + Math.random() * 45) * 100) / 100;
  
  // 磁盘使用率：50%-95% 随机波动
  metrics.disk_usage = Math.round((50 + Math.random() * 45) * 100) / 100;
  
  // 网络流量：随机值
  metrics.network_in = Math.round(Math.random() * 100 * 100) / 100; // MB/s
  metrics.network_out = Math.round(Math.random() * 50 * 100) / 100;   // MB/s
  
  // 服务状态
  const status = {
    services: {}
  };
  
  // 为每个服务生成状态
  nodeConfig.services.forEach(service => {
    // 95% 概率服务正常，5% 概率服务异常
    const isHealthy = Math.random() > 0.05;
    status.services[service] = {
      status: isHealthy ? 'healthy' : 'unhealthy',
      uptime: Math.floor(Math.random() * 86400), // 随机运行时间（秒）
      lastRestart: new Date(Date.now() - Math.random() * 7 * 24 * 60 * 60 * 1000).toISOString()
    };
  });
  
  return { metrics, status };
}

// 单个节点上报函数
async function reportNodeStatus(nodeConfig, reportCount) {
  try {
    const { metrics, status } = generateMetric(nodeConfig);
    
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
    
    return true;
  } catch (error) {
    console.error(`[${nodeConfig.nodeId}] 上报失败: ${error.message}`);
    return false;
  }
}

// 主函数：运行模拟节点
async function runSimulation() {
  console.log('=== 节点模拟上报脚本启动 ===');
  console.log(`服务地址: ${CONFIG.SERVER_URL}`);
  console.log(`上报间隔: ${CONFIG.REPORT_INTERVAL}ms`);
  console.log(`\n模拟节点配置:`);
  
  NODES_CONFIG.forEach(node => {
    console.log(`  - ${node.nodeId} (${node.nodeName}): ${node.stopAfter ? `运行${node.stopAfter}次后停止` : '持续运行'}`);
  });
  console.log('\n');
  
  // 为每个节点维护上报计数
  const reportCounts = {};
  NODES_CONFIG.forEach(node => {
    reportCounts[node.nodeId] = 0;
  });
  
  // 定时上报函数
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
      
      // 检查是否需要停止
      if (node.stopAfter !== null && reportCounts[node.nodeId] >= node.stopAfter) {
        console.log(`[${node.nodeId}] 已达到最大上报次数 (${node.stopAfter})，停止上报`);
      }
    }
    
    console.log('--- 本轮上报完成 ---\n');
  };
  
  // 立即执行一次
  await reportAllNodes();
  
  // 然后定时执行
  setInterval(reportAllNodes, CONFIG.REPORT_INTERVAL);
}

// 优雅关闭
process.on('SIGINT', () => {
  console.log('\n收到 SIGINT 信号，停止模拟');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n收到 SIGTERM 信号，停止模拟');
  process.exit(0);
});

// 启动模拟
runSimulation().catch(error => {
  console.error('模拟运行失败:', error);
  process.exit(1);
});
