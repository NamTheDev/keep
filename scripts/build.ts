import { createHash } from 'node:crypto';
const root = new URL('../', import.meta.url).pathname;
await Bun.$`mkdir -p ${root}dist`;
const build = await Bun.build({
  entrypoints: [`${root}src/main.ts`],
  target: 'browser',
  minify: true,
  outdir: `${root}dist`,
  naming: 'app.js'
});
if (!build.success) {
  for (const log of build.logs) console.error(log);
  process.exit(1);
}
const shell=await Bun.file(`${root}src/shell.css`).text();
const theme=await Bun.file(`${root}src/theme.js`).text();
const css=await Bun.file(`${root}src/style.css`).text();
const appBytes=new Uint8Array(await Bun.file(`${root}dist/app.js`).arrayBuffer());
const fingerprint=(input:string|Uint8Array):string=>createHash('sha256').update(input).digest('hex').slice(0,12);
const cssHash=fingerprint(css),appHash=fingerprint(appBytes);
const template=await Bun.file(`${root}index.html`).text();
const apiBase=Bun.env.KEEP_API_BASE||'';
if(apiBase&&!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(apiBase)&&!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(apiBase))throw Error('Invalid KEEP_API_BASE');
const publishedDays=Bun.env.KEEP_PUBLISHED_RETENTION_DAYS||'';
if(publishedDays&&(!apiBase||!['30','90'].includes(publishedDays)))throw Error('KEEP_PUBLISHED_RETENTION_DAYS requires KEEP_API_BASE and must be 30 or 90');
const cloudMeta=apiBase?'<meta name="keep-cloud" content="'+apiBase+'">':'';
const retentionMeta=publishedDays?'<meta name="keep-published-retention-days" content="'+publishedDays+'">':'';
const html=template.replace('</head>',cloudMeta+retentionMeta+'</head>')
  .replace('src="./theme.js"',`src="./theme.js?v=${fingerprint(theme)}"`)
  .replace('href="./shell.css"',`href="./shell.css?v=${fingerprint(shell)}"`)
  .replace('href="./style.css"',`href="./style.css?v=${cssHash}"`)
  .replace('src="./app.js"',`src="./app.js?v=${appHash}"`);
const baseFavicon=await Bun.file(`${root}node_modules/lucide-static/icons/notebook-pen.svg`).text();
const adaptiveFavicon=baseFavicon.replace(/(<svg\b[^>]*>)/, (tag)=>tag+
  '<style>:root{color:#252525}@media (prefers-color-scheme:dark){:root{color:#f1f1f1}}</style>');
await Promise.all([
  Bun.write(`${root}dist/index.html`,html),
  Bun.write(`${root}dist/theme.js`,theme),
  Bun.write(`${root}dist/style.css`,css),
  Bun.write(`${root}dist/shell.css`,shell),
  Bun.write(`${root}dist/bootstrap.min.css`,await Bun.file(`${root}src/bootstrap.min.css`).text()),
  Bun.write(`${root}dist/favicon.svg`,adaptiveFavicon)
]);
console.log(`Built ${build.outputs.length} JS bundle with Material Symbols Rounded UI icons in dist/`);
