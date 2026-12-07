const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame && location.protocol === 'still:') contextBridge.exposeInMainWorld('stillLocale', {
  language: ipcRenderer.sendSync('still:locale') || 'ru',
  onChange: callback => { ipcRenderer.on('still:language', (_event, value) => callback(value)); }
});

try {
  const policy = ipcRenderer.sendSync('still:page-policy');
  if (process.isMainFrame && location.protocol === 'still:' && ['settings', 'history', 'passwords', 'attempts'].includes(location.hostname)) contextBridge.exposeInMainWorld('localAI', { request: (action, payload) => ipcRenderer.invoke('still:ai', action, payload), onEvent: callback => { const listener = (_event, data) => callback(data); ipcRenderer.on('still:ai-event', listener); return () => ipcRenderer.removeListener('still:ai-event', listener); } });
  if (/^(music\.youtube\.com|music\.yandex\.(ru|com|kz|by|uz)|music\.yandex|ya\.music)$/.test(location.hostname)) {
    const lockMusic = active => contextBridge.executeInMainWorld({ args: [Boolean(active)], func: locked => {
      const key = Symbol.for('still.music.pause');
      if (!window[key]) {
        const original = HTMLMediaElement.prototype.play;
        window[key] = { locked: false };
        HTMLMediaElement.prototype.play = function (...args) { if (window[key].locked) { this.pause(); return Promise.resolve(); } return original.apply(this, args); };
        document.addEventListener('play', event => { if (window[key].locked && event.target instanceof HTMLMediaElement) event.target.pause(); }, true);
      }
      window[key].locked = locked;
      if (locked) document.querySelectorAll('audio,video').forEach(el => el.pause());
    } });
    lockMusic(policy.musicPause);
    ipcRenderer.on('still:music-lock', (_event, active) => lockMusic(active));
  }
  if (process.isMainFrame && /^https?:$/.test(location.protocol)) {
    document.addEventListener('pointerdown', event => { if (event.isTrusted) ipcRenderer.send('still:page-pointer'); }, true);
    if (policy.offerPasswords) {
      const edited = new WeakMap();
      document.addEventListener('input', event => { if (event.isTrusted && event.target?.form) edited.set(event.target.form, Date.now()); }, true);
      document.addEventListener('submit', event => {
        const form = event.target;
        if (!event.isTrusted || !form || Date.now() - (edited.get(form) || 0) > 300000) return;
        const visible = el => el.getClientRects().length && !el.disabled;
        const passwords = [...form.querySelectorAll('input[type=password]')].filter(el => visible(el) && el.value);
        const password = passwords.find(el => el.autocomplete === 'new-password') || passwords[0];
        if (!password || (passwords.length > 1 && !passwords.some(el => el.autocomplete === 'new-password') && passwords.some(el => el.value !== password.value))) return;
        const inputs = [...form.querySelectorAll('input')].filter(visible);
        const username = inputs.find(el => el.autocomplete === 'username') || inputs.find(el => el.type === 'email') || inputs.find(el => el.type === 'text');
        ipcRenderer.sendSync('still:credential-candidate', { origin: location.origin, username: username?.value || '', password: password.value });
        edited.delete(form);
      }, true);
    }
  }
  if (process.isMainFrame && location.protocol === 'still:' && ['settings', 'history', 'passwords', 'attempts'].includes(location.hostname)) contextBridge.exposeInMainWorld('settingsAPI', {
    request: (action, payload) => ipcRenderer.invoke('still:settings', action, payload),
    onVaultLock: callback => { const listener = () => callback(); ipcRenderer.on('still:vault-lock', listener); return () => ipcRenderer.removeListener('still:vault-lock', listener); }
  });
  if (process.isMainFrame && location.protocol === 'still:' && ['home', 'private'].includes(location.hostname)) contextBridge.exposeInMainWorld('stillHome', { navigate: query => ipcRenderer.send('still:home-search', String(query)) });
  contextBridge.executeInMainWorld({ args: [policy], func: p => {
    const intercept = event => {
      if ((p.focusProtection && ['blur', 'focus'].includes(event.type) && event.target === window) || (p.visibilityProtection && ['visibilitychange', 'webkitvisibilitychange'].includes(event.type))) event.stopImmediatePropagation();
    };
    for (const name of ['blur', 'focus', 'visibilitychange', 'webkitvisibilitychange']) window.addEventListener(name, intercept, true);
    if (p.visibilityProtection) for (const [key, value] of Object.entries({ hidden: false, visibilityState: 'visible', webkitHidden: false, webkitVisibilityState: 'visible' })) if (key in document) Object.defineProperty(Document.prototype, key, { configurable: true, enumerable: true, get() { return value; } });
    if (p.focusProtection) Object.defineProperty(Document.prototype, 'hasFocus', { configurable: true, writable: true, value: function hasFocus() { return true; } });
    if (p.dnt) Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
    if (p.gpc) Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true });
    if (p.reduceHardware) for (const [key, value] of Object.entries({ hardwareConcurrency: 4, deviceMemory: 4 })) Object.defineProperty(Navigator.prototype, key, { configurable: true, get: () => value });
    if (p.blockWebRTC) for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) if (name in window) Object.defineProperty(window, name, { configurable: true, value: function () { throw new DOMException('WebRTC ограничен настройками Still', 'NotAllowedError'); } });
    if (p.protectCanvas) {
      const deny = () => { throw new DOMException('Чтение изображения ограничено настройками Still', 'NotAllowedError'); };
      for (const [name, methods] of [['HTMLCanvasElement', ['toDataURL', 'toBlob']], ['CanvasRenderingContext2D', ['getImageData']], ['OffscreenCanvas', ['convertToBlob']], ['WebGLRenderingContext', ['readPixels']], ['WebGL2RenderingContext', ['readPixels']]]) if (window[name]) for (const method of methods) if (method in window[name].prototype) Object.defineProperty(window[name].prototype, method, { configurable: true, writable: true, value: deny });
    }
    if (p.thirdPartyFrame && p.thirdPartyCookies) Object.defineProperty(Document.prototype, 'cookie', { configurable: true, get: () => '', set: () => {} });
    if (!p.passkeys && window.CredentialsContainer) for (const method of ['create', 'get']) {
      const original = CredentialsContainer.prototype[method];
      CredentialsContainer.prototype[method] = function (options) { return options?.publicKey ? Promise.reject(new DOMException('Passkey отключены настройками Still', 'NotAllowedError')) : original.call(this, options); };
    }
  } });
  ipcRenderer.send('still:policy-applied', { enabled: Boolean(policy.focusProtection || policy.visibilityProtection), ok: true, sandboxed: process.sandboxed, isolated: process.contextIsolated });
} catch (error) { ipcRenderer.send('still:policy-applied', { ok: false, error: String(error.message) }); }
