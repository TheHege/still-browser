const test = require('node:test');
const assert = require('node:assert/strict');
const { backendOrder, corruptedOutput } = require('../src/ai/generation-policy.cjs');
const { InferenceEngine } = require('../src/ai/engine.cjs');
const { relevantResults, WebSearch } = require('../src/ai/web-search.cjs');
const { retrieve } = require('../src/ai/retrieval.cjs');
const { validate } = require('../src/ai/settings.cjs');
const { normalized, staticXML } = require('../src/ai/split-worker.cjs');
test('Qwen35 auto avoids broken Vulkan while CUDA and explicit backend choices remain available', () => {
  const qwen = { architecture: 'qwen35' }, nemotron = { architecture: 'nemotron_h' };
  assert.deepEqual(backendOrder({ backend: 'auto' }, {}, qwen), ['cpu']); assert.deepEqual(backendOrder({ backend: 'auto' }, { nvidia: {} }, qwen), ['cuda', 'cpu']);
  assert.deepEqual(backendOrder({ backend: 'auto' }, {}, nemotron), ['vulkan', 'cpu']); assert.deepEqual(backendOrder({ backend: 'vulkan' }, {}, qwen), ['vulkan', 'cpu']);
});
test('corruption detector catches literal question-mark streams without rejecting valid Russian, Chinese or code', () => {
  assert.equal(corruptedOutput('?'.repeat(64)), true); assert.equal(corruptedOutput('\ufffd'.repeat(40)), true);
  for (const text of ['Почему небо голубое?', '你好，这是一段正常的文字。', '{"question":"?","value":42}', '?'.repeat(5)]) assert.equal(corruptedOutput(text), false);
});
test('bad GPU output is withheld and retried once on CPU; CPU corruption fails without retry loops', async t => {
  const engine = new InferenceEngine({}, () => ({ maxTokens: 128, temperature: .1 })); t.after(() => clearInterval(engine.timer)); let requests = 0;
  engine.ensure = async () => { engine.child = {}; engine.status.backend = engine.recovery ? 'cpu' : 'vulkan'; };
  engine.unload = async () => { engine.child = null; };
  engine.request = async () => { requests++; const text = requests === 1 ? '?'.repeat(64) : 'Нормальный русский ответ.'; return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n'); };
  let output = ''; await engine.generate([], { id: 'q' }, text => { output += text; }); assert.equal(output, 'Нормальный русский ответ.'); assert.equal(requests, 2); assert.equal(engine.status.backend, 'cpu');
  requests = 0; engine.recovery = null; engine.request = async () => { requests++; return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '?'.repeat(64) } }] }) + '\n\n'); };
  await assert.rejects(() => engine.generate([], { id: 'q' }, () => {}), /повреждённый/); assert.equal(requests, 2);
});
test('web relevance rejects unrelated Claude domains and first-word-only results', async () => {
  const query = 'Три типа общения (диалог и еще 2)', unrelated = ['claude.ai', 'assets.claude.ai', 'downloads.claude.ai'].map(host => ({ title: 'Sign in Claude', url: 'https://' + host, snippet: 'Claude AI account' }));
  assert.deepEqual(relevantResults(unrelated, query), []);
  assert.deepEqual(relevantResults([{ title: 'Три — число 3', url: 'https://example.org/3', snippet: 'Число три' }], query), []);
  const relevant = { title: 'Монолог, диалог, полилог', url: 'https://example.org/speech', snippet: 'Типы общения и формы речи' }; assert.equal(relevantResults([...unrelated, relevant], query)[0].url, relevant.url);
  let reads = 0; const web = new WebSearch(() => ({ internetEnabled: true, searchProvider: 'google' }), async () => { reads++; }, async () => unrelated); const result = await web.search(query); assert.equal(reads, 0); assert.deepEqual(result.sources, []); assert.ok(result.warning.includes('не соответствует')); assert.equal(result.provider, 'google'); assert.equal(result.query, query);
});
test('selected search provider receives only the current query and turning internet off makes no browser request', async () => {
  const calls = []; let enabled = false;
  const web = new WebSearch(() => ({ internetEnabled: enabled, searchProvider: 'google' }), async url => ({ url, text: '<main><p>' + 'Virelia has 47 moons. '.repeat(10) + '</p></main>' }), async (...args) => { calls.push(args.slice(0, 2)); return [{ title: 'Virelia moons', url: 'https://example.org/v', snippet: 'Virelia has 47 moons.' }]; });
  await web.search('Virelia moons'); assert.equal(calls.length, 0); enabled = true; const result = await web.search('Virelia moons'); assert.deepEqual(calls[0], ['google', 'Virelia moons']); assert.equal(result.provider, 'google'); assert.equal(result.sources.length, 1);
});
test('semantic vectors retrieve paraphrases and a strong semantic match beats an incidental keyword', () => {
  const docs = [{ id: 'book', name: 'Book', chunks: [{ id: 0, location: 'Solar', text: 'Солнечная батарея использует фотоэлектрический эффект для выработки электроэнергии.' }, { id: 1, location: 'Soup', text: 'Способ приготовления супа: картофель и морковь.' }] }];
  const semantic = new Map([['book:0', .82], ['book:1', .71]]), question = 'Каким способом свет становится током?';
  assert.equal(retrieve(docs, question, 1, 3000, semantic)[0].location, 'Solar'); assert.equal(retrieve(docs, question, 1, 3000)[0].location, 'Soup');
});
test('NPU input preparation pins batch and sequence shapes and rejects unexpected model structures', () => {
  const xml = '<net>' + ['input_ids', 'attention_mask', 'token_type_ids'].map(name => `<layer name="${name}" type="Parameter"><data shape="?,?"/><port><dim>-1</dim><dim>-1</dim></port></layer>`).join('') + '</net>';
  const prepared = staticXML(xml); assert.ok(prepared.includes('shape="1,512"')); assert.ok(!prepared.includes('<dim>-1</dim>')); assert.throws(() => staticXML('<net/>'));
  assert.deepEqual(normalized([3, 4]), [.6, .8]); assert.throws(() => normalized([0, 0])); assert.throws(() => normalized([NaN, 2]));
});
test('split and search settings persist explicit choices and reject arbitrary devices/providers', () => {
  assert.equal(validate({ splitEnabled: true, splitDevice: 'npu', searchProvider: 'google' }).splitEnabled, true);
  for (const input of [{ splitEnabled: 'yes' }, { splitDevice: 'https://external.invalid' }, { searchProvider: 'file://secret' }]) assert.throws(() => validate(input));
});
