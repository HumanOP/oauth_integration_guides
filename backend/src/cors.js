export function corsHeaders(origin, configured) {
  if (!origin) return {};
  const allowed = (configured || 'http://localhost:4321,http://127.0.0.1:4321,https://composio.divyanshu.site').split(',').map(value => value.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'Content-Type, ngrok-skip-browser-warning', vary: 'Origin' };
}
