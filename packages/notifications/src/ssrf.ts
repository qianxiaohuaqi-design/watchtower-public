/**
 * SSRF 安全防护：拒绝向本地回环、内网私有网段以及云服务元数据地址发送 Webhook 请求
 */
export function isSafePublicUrl(urlString: string): { ok: boolean; reason?: string } {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return { ok: false, reason: 'URL 格式不合法' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: '仅支持 HTTP 或 HTTPS 协议' };
  }

  const hostname = url.hostname.toLowerCase().trim();

  // 本地主机名检测
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname === '0.0.0.0' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  ) {
    return { ok: false, reason: '拒绝向本地主机 (localhost/127.0.0.1) 发送通知' };
  }

  // 常见私有 IPv4 段检测 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16)
  const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octet1 = Number(ipv4Match[1]);
    const octet2 = Number(ipv4Match[2]);

    if (octet1 === 10) {
      return { ok: false, reason: '拒绝向私有网段 (10.0.0.0/8) 发送请求' };
    }
    if (octet1 === 172 && octet2 >= 16 && octet2 <= 31) {
      return { ok: false, reason: '拒绝向私有网段 (172.16.0.0/12) 发送请求' };
    }
    if (octet1 === 192 && octet2 === 168) {
      return { ok: false, reason: '拒绝向局域网网段 (192.168.0.0/16) 发送请求' };
    }
    if (octet1 === 169 && octet2 === 254) {
      return { ok: false, reason: '拒绝向链路本地/元数据网段 (169.254.0.0/16) 发送请求' };
    }
  }

  return { ok: true };
}
