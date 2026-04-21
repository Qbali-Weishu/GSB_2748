const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// 配置参数
const CONFIG = {
  NODE_EXPIRE_TIME: parseInt(process.env.NODE_EXPIRE_TIME) || 5 * 60 * 1000,
  CLEANUP_INTERVAL: parseInt(process.env.CLEANUP_INTERVAL) || 60 * 1000,
  MAX_TIMESERIES_ENTRIES: parseInt(process.env.MAX_TIMESERIES_ENTRIES) || 100,
  MAX_METRICS_PER_NODE: parseInt(process.env.MAX_METRICS_PER_NODE) || 50,
  API_TOKEN: process.env.API_TOKEN || 'my-secret-token-2024',
  TRUST_PROXY: process.env.TRUST_PROXY === 'true',
  RATE_LIMIT_WINDOW: parseInt(process.env.RATE_LIMIT_WINDOW) || 60 * 1000,
  RATE_LIMIT_MAX_REQUESTS: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  PERSISTENCE_FILE: process.env.PERSISTENCE_FILE || path.join(__dirname, 'node-status-data.json'),
  PERSISTENCE_INTERVAL: parseInt(process.env.PERSISTENCE_INTERVAL) || 30 * 1000,
  PERSISTENCE_MIN_INTERVAL: parseInt(process.env.PERSISTENCE_MIN_INTERVAL) || 5 * 1000,
  ENABLE_AUTH: process.env.ENABLE_AUTH !== 'false',
};

// 数据存储结构
const nodes = new Map();
const rateLimitStore = new Map();

// 持久化节流状态
let persistenceState = {
  lastSaveTime: 0,
  pendingSave: false,
  saveTimeout: null
};

// 中间件配置
app.use(bodyParser.json());

if (CONFIG.TRUST_PROXY) {
  app.set('trust proxy', true);
  console.log('[配置] 已启用代理信任模式，将使用 X-Forwarded-For 获取真实IP');
}

// 辅助函数：获取真实客户端IP
function getRealIp(req) {
  if (CONFIG.TRUST_PROXY) {
    const xForwardedFor = req.headers['x-forwarded-for'];
    if (xForwardedFor) {
      const ips = xForwardedFor.split(',').map(ip => ip.trim());
      if (ips.length > 0) {
        return ips[0];
      }
    }
    const xRealIp = req.headers['x-real-ip'];
    if (xRealIp) {
      return xRealIp;
    }
  }
  return req.ip || req.connection.remoteAddress || 'unknown';
}

// 中间件：API Token认证
function authenticateToken(req, res, next) {
  if (!CONFIG.ENABLE_AUTH) {
    return next();
  }
  
  const token = req.headers['authorization']?.replace('Bearer ', '') || req.query.token;
  
  if (!token) {
    return res.status(401).json({
      success: false,
      error: '未提供认证Token',
      detail: '请在 Authorization 头中提供 Bearer Token 或在 query 参数中提供 token'
    });
  }
  
  if (token !== CONFIG.API_TOKEN) {
    return res.status(403).json({
      success: false,
      error: 'Token无效'
    });
  }
  
  next();
}

// 中间件：请求频率限制
function rateLimit(req, res, next) {
  const clientIp = getRealIp(req);
  const now = Date.now();
  const windowStart = now - CONFIG.RATE_LIMIT_WINDOW;
  
  if (!rateLimitStore.has(clientIp)) {
    rateLimitStore.set(clientIp, []);
  }
  
  const requestHistory = rateLimitStore.get(clientIp);
  
  // 清理过期的请求记录
  const validRequests = requestHistory.filter(time => time > windowStart);
  rateLimitStore.set(clientIp, validRequests);
  
  if (validRequests.length >= CONFIG.RATE_LIMIT_MAX_REQUESTS) {
    const oldestRequest = Math.min(...validRequests);
    const retryAfter = Math.ceil((oldestRequest + CONFIG.RATE_LIMIT_WINDOW - now) / 1000);
    
    return res.status(429).json({
      success: false,
      error: '请求过于频繁',
      detail: `请稍后重试，${retryAfter}秒后可恢复`,
      retryAfter
    });
  }
  
  validRequests.push(now);
  next();
}

// 应用中间件到所有API端点
app.use('/api/', authenticateToken);
app.use('/api/', rateLimit);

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

// 辅助函数：清理频率限制存储中的过期IP
function cleanupRateLimitStore() {
  const now = Date.now();
  const windowStart = now - CONFIG.RATE_LIMIT_WINDOW;
  let cleanedCount = 0;
  
  for (const [clientIp, requestHistory] of rateLimitStore.entries()) {
    // 只保留时间窗口内的请求记录
    const validRequests = requestHistory.filter(time => time > windowStart);
    
    if (validRequests.length === 0) {
      // 如果没有有效请求，删除整个IP记录
      rateLimitStore.delete(clientIp);
      cleanedCount++;
    } else if (validRequests.length < requestHistory.length) {
      // 更新为只包含有效请求
      rateLimitStore.set(clientIp, validRequests);
    }
  }
  
  if (cleanedCount > 0) {
    console.log(`[清理] 频率限制存储已清理 ${cleanedCount} 个过期IP记录`);
  }
}

// 辅助函数：严格解析数值字符串
// 只接受纯数字格式，不接受混有字母的字符串
function strictParseNumber(value) {
  if (typeof value === 'number') {
    return isFinite(value) ? value : null;
  }
  
  if (typeof value === 'string') {
    const trimmed = value.trim();
    
    if (trimmed === '') {
      return null;
    }
    
    // 严格的数字正则表达式：
    // - 可选的正负号
    // - 整数部分（至少一位数字）
    // - 可选的小数部分（小数点后至少一位数字）
    // - 可选的科学计数法部分
    const strictNumberRegex = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;
    
    if (!strictNumberRegex.test(trimmed)) {
      return null;
    }
    
    const parsed = parseFloat(trimmed);
    
    return isFinite(parsed) ? parsed : null;
  }
  
  return null;
}

// 辅助函数：更新时序数据
function updateTimeseries(nodeInfo, metricName, value, timestamp) {
  if (!nodeInfo.metrics[metricName]) {
    // 检查是否超过指标名数量限制
    const currentMetricsCount = Object.keys(nodeInfo.metrics).length;
    if (currentMetricsCount >= CONFIG.MAX_METRICS_PER_NODE) {
      return false;
    }
    nodeInfo.metrics[metricName] = [];
  }
  
  const timeseries = nodeInfo.metrics[metricName];
  
  timeseries.push({
    value,
    timestamp: timestamp.toISOString()
  });
  
  if (timeseries.length > CONFIG.MAX_TIMESERIES_ENTRIES) {
    timeseries.shift();
  }
  
  return true;
}

// 辅助函数：实际执行文件写入
function doSaveDataToFile() {
  try {
    const dataToSave = {};
    for (const [nodeId, nodeInfo] of nodes.entries()) {
      dataToSave[nodeId] = {
        ...nodeInfo,
        lastReportTime: nodeInfo.lastReportTime.toISOString(),
        registeredAt: nodeInfo.registeredAt.toISOString()
      };
    }
    
    const jsonContent = JSON.stringify(dataToSave, null, 2);
    fs.writeFileSync(CONFIG.PERSISTENCE_FILE, jsonContent, 'utf8');
    
    persistenceState.lastSaveTime = Date.now();
    persistenceState.pendingSave = false;
    
    console.log(`[持久化] 数据已保存到: ${CONFIG.PERSISTENCE_FILE}`);
  } catch (error) {
    console.error(`[持久化] 保存数据失败: ${error.message}`);
  }
}

// 辅助函数：带节流的持久化数据到文件
// 使用节流+防抖策略：
// 1. 如果距离上次保存超过最小间隔，立即保存
// 2. 如果在最小间隔内，设置延迟保存，等待更稳定的状态
function saveDataToFile(force = false) {
  const now = Date.now();
  const timeSinceLastSave = now - persistenceState.lastSaveTime;
  
  // 强制保存或距离上次保存超过最小间隔
  if (force || timeSinceLastSave >= CONFIG.PERSISTENCE_MIN_INTERVAL) {
    // 清除之前的延迟保存
    if (persistenceState.saveTimeout) {
      clearTimeout(persistenceState.saveTimeout);
      persistenceState.saveTimeout = null;
    }
    
    doSaveDataToFile();
  } else if (!persistenceState.pendingSave) {
    // 设置延迟保存
    const delay = CONFIG.PERSISTENCE_MIN_INTERVAL - timeSinceLastSave;
    persistenceState.pendingSave = true;
    
    persistenceState.saveTimeout = setTimeout(() => {
      doSaveDataToFile();
    }, delay);
    
    console.log(`[持久化] 数据变更已记录，将在 ${delay}ms 后保存（节流保护）`);
  }
}

// 辅助函数：从文件加载数据
function loadDataFromFile() {
  try {
    if (fs.existsSync(CONFIG.PERSISTENCE_FILE)) {
      const fileContent = fs.readFileSync(CONFIG.PERSISTENCE_FILE, 'utf8');
      const loadedData = JSON.parse(fileContent);
      
      let loadedCount = 0;
      const now = Date.now();
      
      for (const [nodeId, nodeInfo] of Object.entries(loadedData)) {
        const lastReportTime = new Date(nodeInfo.lastReportTime);
        
        // 只加载未过期的节点
        if (now - lastReportTime.getTime() <= CONFIG.NODE_EXPIRE_TIME) {
          nodes.set(nodeId, {
            ...nodeInfo,
            lastReportTime: lastReportTime,
            registeredAt: new Date(nodeInfo.registeredAt)
          });
          loadedCount++;
        }
      }
      
      if (loadedCount > 0) {
        console.log(`[持久化] 已从文件加载 ${loadedCount} 个节点数据`);
      }
    }
  } catch (error) {
    console.error(`[持久化] 加载数据失败: ${error.message}`);
  }
}

// API 端点：节点注册和状态上报
app.post('/api/report', (req, res) => {
  try {
    const { nodeId, nodeName, nodeIp, status, metrics } = req.body;
    const clientIp = getRealIp(req);
    
    if (!nodeId) {
      return res.status(400).json({
        success: false,
        error: '缺少必需参数: nodeId'
      });
    }
    
    const now = new Date();
    const warnings = [];
    const errors = [];
    
    let nodeInfo;
    const isNewNode = !nodes.has(nodeId);
    
    if (isNewNode) {
      nodeInfo = {
        id: nodeId,
        name: nodeName || nodeId,
        ip: nodeIp || clientIp,
        lastReportTime: now,
        status: {},
        metrics: {},
        registeredAt: now
      };
      nodes.set(nodeId, nodeInfo);
      console.log(`[注册] 新节点注册: ${nodeId} (${nodeInfo.name}) IP: ${nodeInfo.ip}`);
    } else {
      nodeInfo = nodes.get(nodeId);
      
      // 节点信息保护：检查IP是否匹配
      const requestIp = nodeIp || clientIp;
      if (nodeInfo.ip !== requestIp) {
        // 允许IP变化，但记录警告
        const oldIp = nodeInfo.ip;
        nodeInfo.ip = requestIp;
        warnings.push(`节点IP已更新: ${oldIp} -> ${requestIp}`);
        console.log(`[警告] 节点IP变化: ${nodeId} ${oldIp} -> ${requestIp}`);
      }
      
      nodeInfo.lastReportTime = now;
      if (nodeName) nodeInfo.name = nodeName;
    }
    
    // 更新状态
    if (status && typeof status === 'object') {
      nodeInfo.status = { ...nodeInfo.status, ...status };
    }
    
    // 处理指标数据
    const invalidMetrics = [];
    const skippedMetrics = [];
    
    if (metrics && typeof metrics === 'object') {
      for (const [metricName, value] of Object.entries(metrics)) {
        // 使用严格解析函数
        const numValue = strictParseNumber(value);
        
        if (numValue === null) {
          let reason;
          if (typeof value === 'string') {
            if (value.trim() === '') {
              reason = '空字符串';
            } else {
              reason = '字符串包含非数字字符，无法严格解析为数值';
            }
          } else if (typeof value === 'number') {
            reason = '不是有限数值（Infinity或NaN）';
          } else {
            reason = `不支持的类型: ${typeof value}`;
          }
          
          invalidMetrics.push({
            name: metricName,
            value: value,
            reason: reason
          });
          continue;
        }
        
        // 更新时序数据
        const updated = updateTimeseries(nodeInfo, metricName, numValue, now);
        if (!updated) {
          skippedMetrics.push({
            name: metricName,
            reason: `已达到每个节点最大指标数量限制 (${CONFIG.MAX_METRICS_PER_NODE})`
          });
        }
      }
    }
    
    // 收集警告信息（所有指标问题都作为警告，不中断正常指标处理）
    if (invalidMetrics.length > 0) {
      warnings.push(`发现 ${invalidMetrics.length} 个无效指标已被忽略`);
      console.log(`[警告] 节点 ${nodeId} 存在无效指标:`, invalidMetrics);
    }
    
    if (skippedMetrics.length > 0) {
      warnings.push(`有 ${skippedMetrics.length} 个指标因超出限制未被处理`);
      console.log(`[警告] 节点 ${nodeId} 指标超出限制:`, skippedMetrics);
    }
    
    console.log(`[上报] 节点状态更新: ${nodeId}`);
    
    // 上报成功后立即持久化保存（防止崩溃丢数据）
    saveDataToFile();
    
    const response = {
      success: true,
      message: isNewNode ? '节点注册成功' : '状态上报成功',
      nodeId,
      timestamp: now.toISOString()
    };
    
    if (warnings.length > 0) {
      response.warnings = warnings;
    }
    
    // 返回无效和跳过的指标详情（如果有）
    if (invalidMetrics.length > 0 || skippedMetrics.length > 0) {
      response.details = {};
      if (invalidMetrics.length > 0) {
        response.details.invalidMetrics = invalidMetrics;
      }
      if (skippedMetrics.length > 0) {
        response.details.skippedMetrics = skippedMetrics;
      }
    }
    
    res.json(response);
    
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
    const maxMetricsCount = metricsCount ? parseInt(metricsCount) : 10;
    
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
        timeSinceLastReport: Math.floor(timeSinceLastReport / 1000),
        isExpired,
        status: nodeInfo.status,
        registeredAt: nodeInfo.registeredAt.toISOString(),
        metricsCount: Object.keys(nodeInfo.metrics).length
      };
      
      if (shouldIncludeMetrics) {
        nodeStatus.metrics = {};
        for (const [metricName, timeseries] of Object.entries(nodeInfo.metrics)) {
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
    
    statusList.sort((a, b) => 
      new Date(b.lastReportTime) - new Date(a.lastReportTime)
    );
    
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      totalNodes: statusList.length,
      expiredNodes: statusList.filter(n => n.isExpired).length,
      activeNodes: statusList.filter(n => !n.isExpired).length,
      config: {
        maxMetricsPerNode: CONFIG.MAX_METRICS_PER_NODE,
        nodeExpireTimeSeconds: CONFIG.NODE_EXPIRE_TIME / 1000
      },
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
      registeredAt: nodeInfo.registeredAt.toISOString(),
      metricsCount: Object.keys(nodeInfo.metrics).length
    };
    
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

// API 端点：手动删除节点
app.delete('/api/status/:nodeId', (req, res) => {
  try {
    const { nodeId } = req.params;
    
    if (!nodes.has(nodeId)) {
      return res.status(404).json({
        success: false,
        error: `节点不存在: ${nodeId}`
      });
    }
    
    nodes.delete(nodeId);
    console.log(`[删除] 节点已被手动删除: ${nodeId}`);
    
    res.json({
      success: true,
      message: `节点已删除: ${nodeId}`,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error(`[错误] 删除节点失败: ${error.message}`);
    res.status(500).json({
      success: false,
      error: '服务器内部错误'
    });
  }
});

// API 端点：健康检查（不需要认证）
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    totalNodes: nodes.size,
    activeNodes: Array.from(nodes.values()).filter(n => 
      Date.now() - n.lastReportTime.getTime() <= CONFIG.NODE_EXPIRE_TIME
    ).length,
    config: {
      nodeExpireTimeSeconds: Math.floor(CONFIG.NODE_EXPIRE_TIME / 1000),
      nodeExpireTimeMinutes: Math.round(CONFIG.NODE_EXPIRE_TIME / 1000 / 60 * 10) / 10,
      cleanupIntervalSeconds: Math.floor(CONFIG.CLEANUP_INTERVAL / 1000),
      maxTimeseriesEntries: CONFIG.MAX_TIMESERIES_ENTRIES,
      maxMetricsPerNode: CONFIG.MAX_METRICS_PER_NODE,
      trustProxy: CONFIG.TRUST_PROXY,
      enableAuth: CONFIG.ENABLE_AUTH,
      rateLimitWindowSeconds: Math.floor(CONFIG.RATE_LIMIT_WINDOW / 1000),
      rateLimitMaxRequests: CONFIG.RATE_LIMIT_MAX_REQUESTS,
      persistenceEnabled: true,
      persistenceFile: CONFIG.PERSISTENCE_FILE,
      persistenceMinIntervalSeconds: Math.floor(CONFIG.PERSISTENCE_MIN_INTERVAL / 1000)
    }
  });
});

// 启动服务器前先加载持久化数据
loadDataFromFile();

// 启动服务器
const server = app.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log('状态汇聚服务已启动');
  console.log(`服务地址: http://localhost:${PORT}`);
  console.log('='.repeat(60));
  console.log('\nAPI 端点:');
  console.log('  - POST /api/report    节点注册和状态上报');
  console.log('  - GET  /api/status    获取所有节点状态');
  console.log('  - GET  /api/status/:nodeId  获取单个节点状态');
  console.log('  - DELETE /api/status/:nodeId  手动删除节点');
  console.log('  - GET  /health        健康检查');
  console.log('\n配置参数:');
  const nodeExpireSeconds = Math.floor(CONFIG.NODE_EXPIRE_TIME / 1000);
  const nodeExpireMinutes = Math.round(CONFIG.NODE_EXPIRE_TIME / 1000 / 60 * 10) / 10;
  console.log(`  - 节点过期时间: ${nodeExpireSeconds} 秒 (${nodeExpireMinutes} 分钟)`);
  console.log(`  - 清理检查间隔: ${Math.floor(CONFIG.CLEANUP_INTERVAL / 1000)} 秒`);
  console.log(`  - 时序数据保留: ${CONFIG.MAX_TIMESERIES_ENTRIES} 条/指标`);
  console.log(`  - 单节点指标上限: ${CONFIG.MAX_METRICS_PER_NODE} 个`);
  console.log(`  - 代理信任模式: ${CONFIG.TRUST_PROXY ? '开启' : '关闭'}`);
  console.log(`  - API认证: ${CONFIG.ENABLE_AUTH ? '开启' : '关闭'}`);
  console.log(`  - 频率限制: ${CONFIG.RATE_LIMIT_MAX_REQUESTS} 次/${Math.floor(CONFIG.RATE_LIMIT_WINDOW / 1000)} 秒`);
  console.log(`  - 数据持久化文件: ${CONFIG.PERSISTENCE_FILE}`);
  console.log(`  - 持久化最小间隔: ${Math.floor(CONFIG.PERSISTENCE_MIN_INTERVAL / 1000)} 秒`);
  console.log(`  - 定时持久化间隔: ${Math.floor(CONFIG.PERSISTENCE_INTERVAL / 1000)} 秒`);
  
  if (CONFIG.ENABLE_AUTH) {
    console.log('\n⚠️  API认证已开启，请使用以下方式认证:');
    console.log('   方式1: Header - Authorization: Bearer <token>');
    console.log('   方式2: Query  - ?token=<token>');
    console.log(`   当前Token: ${CONFIG.API_TOKEN}`);
  }
  
  console.log('\n使用示例:');
  console.log('  1. 启动服务: npm start');
  console.log('  2. 节点上报: node simulate-node.js');
  console.log('  3. 查询状态: node query-status.js');
  console.log('='.repeat(60));
});

// 启动定时清理任务
setInterval(cleanupExpiredNodes, CONFIG.CLEANUP_INTERVAL);
console.log(`\n[定时任务] 过期节点清理任务已启动，间隔 ${Math.floor(CONFIG.CLEANUP_INTERVAL / 1000)} 秒`);

// 启动频率限制存储清理任务
setInterval(cleanupRateLimitStore, CONFIG.CLEANUP_INTERVAL * 2);
console.log(`[定时任务] 频率限制存储清理任务已启动，间隔 ${Math.floor(CONFIG.CLEANUP_INTERVAL * 2 / 1000)} 秒`);

// 启动定时持久化任务
setInterval(saveDataToFile, CONFIG.PERSISTENCE_INTERVAL);
console.log(`[定时任务] 数据持久化任务已启动，间隔 ${Math.floor(CONFIG.PERSISTENCE_INTERVAL / 1000)} 秒`);

// 优雅关闭
async function gracefulShutdown(signal) {
  console.log(`\n[关闭] 收到 ${signal} 信号，正在关闭服务...`);
  
  // 保存数据
  saveDataToFile();
  
  server.close(() => {
    console.log('[关闭] 服务已关闭');
    process.exit(0);
  });
  
  // 强制关闭超时
  setTimeout(() => {
    console.error('[关闭] 强制关闭超时');
    process.exit(1);
  }, 5000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
