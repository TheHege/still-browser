const $ = id => document.getElementById(id);
async function request(action, payload) { const result = await localAI.request(action, payload); if (!result.ok) alert(result.error); return result.data; }
function render(data) { const p = data.settings.pip; $('provider').value = data.settings.provider; $('mode').value = p.mode; $('mode').disabled = data.settings.provider === 'gemini'; document.body.className = p.title && !(data.settings.provider === 'local' && p.mode === 'text') ? '' : 'no-title'; const rgb = [1, 3, 5].map(i => parseInt(p.background.slice(i, i + 2), 16)).join(','); const bar = document.querySelector('.bar'); bar.style.background = 'rgba(' + rgb + ',' + p.backgroundOpacity + ')'; bar.style.color = p.aiColor; }
$('provider').onchange = () => request('provider', $('provider').value);
$('mode').onchange = () => request('settings', { pip: { mode: $('mode').value } });
for (const [id, command] of [['settings', 'settings-open'], ['dock', 'pip-dock'], ['minimize', 'pip-minimize'], ['maximize', 'pip-maximize']]) $(id).onclick = () => request(command);
localAI.onEvent(event => { if (event.kind === 'state') render(event.data); }); request('state').then(render);
