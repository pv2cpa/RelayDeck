// The companion deliberately stays on loopback, including via ADB reverse.
function localHost(req, port) {
  return ["127.0.0.1", "localhost", "[::1]"].some((host) => req.headers.host === host + ":" + port);
}

function localOrigin(origin, port) {
  if (typeof origin !== "string") return false;
  return ["127.0.0.1", "localhost", "[::1]"].some((host) => origin === "http://" + host + ":" + port);
}

function sameSiteForm(req, port) {
  if (req.headers.origin !== undefined) return localOrigin(req.headers.origin, port);
  try { return localOrigin(new URL(req.headers.referer).origin, port); } catch { return false; }
}

function allowDashboardUpgrade(req, port) {
  if (!localHost(req, port)) return false;
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch { return false; }
  return url.pathname === "/ws" && req.headers.origin === undefined &&
    url.searchParams.get("device") === "carthing" && url.searchParams.get("ui") === "native";
}

module.exports = { localHost, localOrigin, sameSiteForm, allowDashboardUpgrade };
