const express = require('express');
const bodyParser = require('body-parser');

const app = express();
const PORT = process.env.PORT || 3000;

// 配置参数
const CONFIG = {
  NODE_EXPIRE_TIME: 5 * 60 * 1000, // 节点过期时间：5分钟（毫秒）
  CLEANUP_INTERVAL: 60 * 1000, // 清理间隔：1分钟（毫秒）
  MAX_TIMESERIES_ENTRIES: 100, // 每个指标保留的最大时序数据条数
};

// 数据存储结构
// nodes: Map<nodeId, nodeInfo>
// nodeInfo 结构:
// {
//   id: string,           // 节点ID
//   name: string,         // 节点名称
//   ip: string,           // 节点IP
//   lastReportTime: Date, // 最后上报时间
//   status: object,       // 当前状态
//   metrics: object,      // 时序指标数据 { metricName: [{value, timestamp}] }
// }
const nodes = new Map();

// 中间件配置
app.use(bodyParser.json());

// 辅助函数：清理过期节点
function cleanupExpiredNodes() {
  const now = Date.now();
  let expiredCount = 0;
  
  for (const [nodeId, nodeInfo] of nodes.entries()) {
    if (now - nodeInfo.lastReportTime.getTime() > CONFIG.NODE_EXPIRE_TIME) {
      nodes.delete(nodeId);
      expiredCount++;
      console.log(`[清理] 过期节点已移除: ${nodeId}`);
    }
  }
  
  if (expiredCount > 0) {
    console.log(`[清理] 共移除 ${expiredCount} 个过期节点`);
  }
}

// 辅助函数：更新时序数据
function updateTimeseries(nodeInfo, metricName, value, timestamp) {
  if (!nodeInfo.metrics[metricName]) {
    nodeInfo.metrics[metricName] = [];
  }
  
  const timeseries = nodeInfo.metrics[metricName];
  
  // 添加新数据点
  timeseries.push({
    value,
    timestamp: timestamp.toISOString()
  });
  
  // 限制数据点数量
  if (timeseries.length > CONFIG.MAX_TIMESERIES_ENTRIES) {
    timeseries.shift();
  }
}

// API 端点：节点注册和状态上报
// 设计为单端点，简化客户端实现：注册即上报，上报即更新
app.post('/api/report', (req, res) => {
  try {
    const { nodeId, nodeName, nodeIp, status, metrics } = req.body;
    
    // 验证必需参数
    if (!nodeId) {
      return res.status(400).json({
        success: false,
        error: '缺少必需参数: nodeId'
      });
    }
    
    const now = new Date();
    
    // 查找或创建节点信息
    let nodeInfo;
    const isNewNode = !nodes.has(nodeId);
    
    if (isNewNode) {
      nodeInfo = {
        id: nodeId,
        name: nodeName || nodeId,
        ip: nodeIp || req.ip,
        lastReportTime: now,
        status: {},
        metrics: {},
        registeredAt: now
      };
      nodes.set(nodeId, nodeInfo);
      console.log(`[注册] 新节点注册: ${nodeId} (${nodeInfo.name})`);
    } else {
      nodeInfo = nodes.get(nodeId);
      nodeInfo.lastReportTime = now;
      // 更新节点信息（如果提供了）
      if (nodeName) nodeInfo.name = nodeName;
      if (nodeIp) nodeInfo.ip = nodeIp;
    }
    
    // 更新状态
    if (status && typeof status === 'object') {
      nodeInfo.status = { ...nodeInfo.status, ...status };
    }
    
    // 更新指标时序数据
    if (metrics && typeof metrics === 'object') {
      for (const [metricName, value] of Object.entries(metrics)) {
        // 只处理数值类型的指标
        if (typeof value === 'number' || (typeof value === 'string' && !isNaN(parseFloat(value)))) {
          const numValue = typeof value === 'number' ? value : parseFloat(value);
          updateTimeseries(nodeInfo, metricName, numValue, now);
        }
      }
    }
    
    console.log(`[上报] 节点状态更新: ${nodeId}`);
    
    res.json({
      success: true,
      message: isNewNode ? '节点注册成功' : '状态上报成功',
      nodeId,
      timestamp: now.toISOString()
    });
    
  } catch (error) {
    console.error(`[错误] 处理上报请求失败: ${error.message}`);
    res.status(500).json({
      success: false,
      error: '服务器内部错误'
    });
  }
});

// API 端点：获取所有节点状态
app.get('/api/status', (req, res) => {
  try {
    const { includeMetrics, metricsCount } = req.query;
    const shouldIncludeMetrics = includeMetrics === 'true' || includeMetrics === '1';
    const maxMetricsCount = metricsCount ? parseInt(metricsCount) : 10; // 默认返回最近10条
    
    const statusList = [];
    const now = Date.now();
    
    for (const [nodeId, nodeInfo] of nodes.entries()) {
      const timeSinceLastReport = now - nodeInfo.lastReportTime.getTime();
      const isExpired = timeSinceLastReport > CONFIG.NODE_EXPIRE_TIME;
      
      const nodeStatus = {
        nodeId: nodeInfo.id,
        nodeName: nodeInfo.name,
        nodeIp: nodeInfo.ip,
        lastReportTime: nodeInfo.lastReportTime.toISOString(),
        timeSinceLastReport: Math.floor(timeSinceLastReport / 1000), // 秒
        isExpired,
        status: nodeInfo.status,
        registeredAt: nodeInfo.registeredAt.toISOString()
      };
      
      // 如果需要包含指标数据
      if (shouldIncludeMetrics) {
        nodeStatus.metrics = {};
        for (const [metricName, timeseries] of Object.entries(nodeInfo.metrics)) {
          // 只返回最近的 N 条数据
          const recentData = timeseries.slice(-maxMetricsCount);
          if (recentData.length > 0) {
            nodeStatus.metrics[metricName] = {
              latest: recentData[recentData.length - 1].value,
              timeseries: recentData
            };
          }
        }
      }
      
      statusList.push(nodeStatus);
    }
    
    // 按最后上报时间排序，最新的在前
    statusList.sort((a, b) => 
      new Date(b.lastReportTime) - new Date(a.lastReportTime)
    );
    
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      totalNodes: statusList.length,
      expiredNodes: statusList.filter(n => n.isExpired).length,
      nodes: statusList
    });
    
  } catch (error) {
    console.error(`[错误] 获取节点状态失败: ${error.message}`);
    res.status(500).json({
      success: false,
      error: '服务器内部错误'
    });
  }
});

// API 端点：获取单个节点状态
app.get('/api/status/:nodeId', (req, res) => {
  try {
    const { nodeId } = req.params;
    const { metricsCount } = req.query;
    const maxMetricsCount = metricsCount ? parseInt(metricsCount) : CONFIG.MAX_TIMESERIES_ENTRIES;
    
    if (!nodes.has(nodeId)) {
      return res.status(404).json({
        success: false,
        error: `节点不存在: ${nodeId}`
      });
    }
    
    const nodeInfo = nodes.get(nodeId);
    const now = Date.now();
    const timeSinceLastReport = now - nodeInfo.lastReportTime.getTime();
    const isExpired = timeSinceLastReport > CONFIG.NODE_EXPIRE_TIME;
    
    const nodeStatus = {
      nodeId: nodeInfo.id,
      nodeName: nodeInfo.name,
      nodeIp: nodeInfo.ip,
      lastReportTime: nodeInfo.lastReportTime.toISOString(),
      timeSinceLastReport: Math.floor(timeSinceLastReport / 1000),
      isExpired,
      status: nodeInfo.status,
      registeredAt: nodeInfo.registeredAt.toISOString()
    };
    
    // 包含完整的指标时序数据
    nodeStatus.metrics = {};
    for (const [metricName, timeseries] of Object.entries(nodeInfo.metrics)) {
      const recentData = timeseries.slice(-maxMetricsCount);
      if (recentData.length > 0) {
        nodeStatus.metrics[metricName] = {
          latest: recentData[recentData.length - 1].value,
          count: timeseries.length,
          timeseries: recentData
        };
      }
    }
    
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      node: nodeStatus
    });
    
  } catch (error) {
    console.error(`[错误] 获取单个节点状态失败: ${error.message}`);
    res.status(500).json({
      success: false,
      error: '服务器内部错误'
    });
  }
});

// API 端点：健康检查
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    totalNodes: nodes.size,
    config: CONFIG
  });
});

// 启动服务器
const server = app.listen(PORT, () => {
  console.log(`状态汇聚服务已启动`);
  console.log(`服务地址: http://localhost:${PORT}`);
  console.log(`API 端点:`);
  console.log(`  - POST /api/report    节点注册和状态上报`);
  console.log(`  - GET  /api/status    获取所有节点状态`);
  console.log(`  - GET  /api/status/:nodeId  获取单个节点状态`);
  console.log(`  - GET  /health        健康检查`);
  console.log(`\n配置参数:`);
  console.log(`  - 节点过期时间: ${CONFIG.NODE_EXPIRE_TIME / 1000 / 60} 分钟`);
  console.log(`  - 清理检查间隔: ${CONFIG.CLEANUP_INTERVAL / 1000} 秒`);
  console.log(`  - 时序数据保留: ${CONFIG.MAX_TIMESERIES_ENTRIES} 条/指标`);
  console.log(`\n使用示例:`);
  console.log(`  1. 启动服务: npm start`);
  console.log(`  2. 节点上报: node simulate-node.js`);
  console.log(`  3. 查询状态: node query-status.js`);
});

// 启动定时清理任务
setInterval(cleanupExpiredNodes, CONFIG.CLEANUP_INTERVAL);
console.log(`\n[定时任务] 过期节点清理任务已启动，间隔 ${CONFIG.CLEANUP_INTERVAL / 1000} 秒`);

// 优雅关闭
process.on('SIGTERM', () => {
  console.log('\n[关闭] 收到 SIGTERM 信号，正在关闭服务...');
  server.close(() => {
    console.log('[关闭] 服务已关闭');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('\n[关闭] 收到 SIGINT 信号，正在关闭服务...');
  server.close(() => {
    console.log('[关闭] 服务已关闭');
    process.exit(0);
  });
});
