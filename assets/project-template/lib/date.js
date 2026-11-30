// 本地时区日期 / 文件名安全时间戳。
//
// 为什么必须有这个模块：new Date().toISOString() 取的是 UTC 日期。本地 07:00 的
// UTC 日期仍是前一天，与前一晚的 lastRunDate 相同，会让开机补投被误判成
// 「今天已执行过」而静默跳过。凡是「今天」「日志文件名」「快照时间戳」一律走本地时区。

function pad2(n) {
  return String(n).padStart(2, '0');
}

// 本地时区 YYYY-MM-DD
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 文件名安全的时间戳（本地时区），YYYY-MM-DD_HH-mm-ss-SSS
function localStamp(d = new Date()) {
  return (
    `${localDate(d)}_` +
    `${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}-` +
    String(d.getMilliseconds()).padStart(3, '0')
  );
}

module.exports = { localDate, localStamp, pad2 };
