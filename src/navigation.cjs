function normalizeAddress(input, searchEngine = 'google') {
  const text = String(input ?? '').trim();
  if (!text || text === 'still://home' || text === 'still://home/') return 'still://home/';
  if (text === 'still://check' || text === 'still://check/') return 'still://check/';
  if (text === 'still://private' || text === 'still://private/') return 'still://private/';
  if (/^still:\/\/(settings|history|passwords|attempts)\/?(?:#.*)?$/.test(text)) return new URL(text).href;
  if (/^https?:\/\//i.test(text)) {
    const url = new URL(text);
    if (url.username || url.password) throw new Error('Адрес с логином или паролем не поддерживается.');
    return url.href;
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^localhost:\d/i.test(text)) {
    throw new Error('Поддерживаются адреса http:// и https://.');
  }
  if (!/\s/.test(text) && (/\./.test(text) || /^localhost(?::\d+)?(?:\/|$)/i.test(text))) {
    return normalizeAddress((/^localhost(?::|\/|$)/i.test(text) ? 'http://' : 'https://') + text, searchEngine);
  }
  return ({ google: 'https://www.google.com/search?q=', duckduckgo: 'https://duckduckgo.com/?q=', bing: 'https://www.bing.com/search?q=' }[searchEngine] || 'https://www.google.com/search?q=') + encodeURIComponent(text);
}

function allowedNavigation(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ||
      (url.protocol === 'still:' && ['home', 'private', 'check', 'frame', 'settings', 'history', 'passwords', 'attempts', 'ai'].includes(url.hostname));
  } catch { return false; }
}

module.exports = { normalizeAddress, allowedNavigation };
