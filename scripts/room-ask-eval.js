#!/usr/bin/env node
/**
 * How well a local model turns plain requests into rooms: asks it every request in
 * test/fixtures/room-ask/requests.json, compares the filled form with what is expected and lays out
 * every room it asked for. Needs a running Ollama; nothing else is contacted.
 *
 *   node scripts/room-ask-eval.js --model qwen3:8b [--url http://127.0.0.1:11434] [--set practice|test] [--out results.json]
 *
 * Tune the prompt on the practice set only; the test set is the score.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRoomAsk, roomAskMessages, roomAskSchema } from '../src/room-ask.js';
import { generateHousePlan } from '../src/house-plan.js';

/** What is wrong with a form for a request: a list of words, empty when it is right. */
export function judgeRoomAsk(want, form) {
  let made; try { made = readRoomAsk(form); } catch (e) { return [e.message]; }
  if (want.room === false) return made ? ['took it for a building'] : [];
  if (!made) return ['did not take it for a building'];
  const bad = [], said = (key, dflt) => { if (want[key] === 'any') return; const ok = want[key] ? form[key] === want[key] : ['unsaid', dflt].includes(form[key]); if (!ok) bad.push(`${key} ${form[key]}`); };
  if (!want.storeys.includes(form.storeys.join('+'))) bad.push(`storeys ${form.storeys.join('+')}`);
  if (want.size && form.size !== want.size) bad.push(`size ${form.size}`);
  if (want.width ? form.width !== want.width || form.depth !== want.depth : form.width || form.depth) bad.push(`tiles ${form.width} by ${form.depth}`);
  said('door', 'south'); said('walls', 'timber');
  if (form.wooden_furniture_only !== (want.wooden === true)) bad.push(`wooden ${form.wooden_furniture_only}`);
  if (want.cannot === true && !form.cannot.length) bad.push('left something out without saying so');
  if (want.cannot === undefined && form.cannot.length) bad.push(`says it cannot: ${form.cannot.join('; ')}`);
  try { generateHousePlan({ ...made.brief, seed: want.ask }, { material: made.material }); } catch (e) { bad.push(`no room: ${e.message}`); }
  return bad;
}

async function ask(url, model, request) {
  const res = await fetch(`${url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: false, think: false, format: roomAskSchema(request), messages: roomAskMessages(request), options: { temperature: 0, seed: 1, num_ctx: 4096, num_predict: 300 } }) });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return JSON.parse((await res.json()).message.content);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const opt = { url: 'http://127.0.0.1:11434', set: 'test' };
  for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  const list = JSON.parse(await readFile(new URL('../test/fixtures/room-ask/requests.json', import.meta.url), 'utf8'))[opt.set];
  if (!opt.model || !list) { console.error('Usage: node scripts/room-ask-eval.js --model NAME [--url URL] [--set practice|test] [--out FILE.json]'); process.exit(2); }
  const results = []; let right = 0;
  for (const want of list) {
    const began = Date.now(); let form = null, bad;
    try { form = await ask(opt.url, opt.model, want.ask); bad = judgeRoomAsk(want, form); } catch (e) { bad = [`no answer: ${e.message}`]; }
    if (!bad.length) right++;
    results.push({ ask: want.ask, form, bad, seconds: (Date.now() - began) / 1000 });
    console.log(`${bad.length ? 'MISS' : 'ok  '} ${want.ask}${bad.length ? `  -> ${bad.join(' | ')}` : ''}`);
  }
  console.log(`${opt.model} ${opt.set}: ${right} of ${list.length} right (${Math.round(100 * right / list.length)}%), ${(results.reduce((n, r) => n + r.seconds, 0) / list.length).toFixed(1)} s each`);
  if (opt.out) await writeFile(opt.out, `${JSON.stringify(results, null, 1)}\n`);
}
