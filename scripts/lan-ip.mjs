// Prints this machine's LAN IPv4 addresses so phones on the same Wi-Fi can reach it.
import os from 'node:os';

const rows = [];
for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
  for (const a of addrs ?? []) {
    if (a.family === 'IPv4' && !a.internal) rows.push({ interface: name, address: a.address });
  }
}
if (rows.length === 0) {
  console.error('No LAN IPv4 address found. Are you connected to Wi-Fi?');
  process.exit(1);
}
for (const r of rows) {
  console.log(`${r.interface.padEnd(14)} ${r.address}`);
}
console.log('\nOn a phone, open http://' + rows[0].address + ':5173 (pnpm dev) or :3000 (docker compose).');
console.log('Nothing needs configuring: with S3_PUBLIC_PORT=9000 in .env, storage links follow the address the browser used.');
