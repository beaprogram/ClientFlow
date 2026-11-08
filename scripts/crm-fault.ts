/**
 * Demo helper: queue failures in the running mock CRM.
 *   npm run crm:fault -- error_503 error_503     # next two deliveries get 503s (auto-retry recovers)
 *   npm run crm:fault -- timeout_after_commit    # CRM saves, response times out; retry replays, no duplicate
 *   npm run crm:fault -- reject_422              # permanent rejection → "Needs attention" + Retry button
 *   npm run crm:fault -- clear                   # remove queued faults
 *   npm run crm:fault -- stats                   # show request/created/replayed counts
 */
const base = `http://127.0.0.1:${process.env.MOCK_CRM_PORT ?? 4500}`;
const args = process.argv.slice(2);
const valid = ['error_503', 'error_500', 'rate_limit', 'timeout', 'timeout_after_commit', 'reject_422'];

if (args[0] === 'stats') {
  console.log(await (await fetch(`${base}/__admin/stats`)).json());
} else if (args[0] === 'clear') {
  console.log(await (await fetch(`${base}/__admin/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clear: true }) })).json());
} else {
  const bad = args.filter((a) => !valid.includes(a));
  if (!args.length || bad.length) {
    console.error(`Usage: npm run crm:fault -- <${valid.join('|')}>... | clear | stats`);
    process.exit(1);
  }
  const res = await fetch(`${base}/__admin/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ faults: args }) });
  console.log('Queued faults:', (await res.json()).queued);
}
