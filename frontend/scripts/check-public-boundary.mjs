// Two independent checks. Inspect Vite's actual module graph before minification
// and scan the final static tree including metadata and worker source.
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const restricted = /(?:^|\/)(?:research\/|vprog\.css$|(?:Vprog(?:Workspace|Picker|ProofInspector|Model|Policy|Project|Verification|Vectors)|treasury(?:Exit|Example|Rehearsal|Settlement))\.)/i;
const operations = /(?:[?&]vprog=|[?&]rehearsal=treasury|vprog-workspace|vp-choices|treasury-rehearsal|covex\.vprog\.|\bfictional credits\b|\blocal vProg\b|\bvProg Studio\b|\bOpen the grant example\b|\bTry the vProg\b|\bImport vProg\b|\bgrant 042\b)/i;
const privateAsset = /(?:vprog(?:Workspace|Picker|ProofInspector|Model|Policy|Project|Verification|Vectors)|treasury(?:Exit|Example|Rehearsal|Settlement))[-.]/i;
const heading = 'How verifiable programs could help';
const explanation = 'A verifiable program, or vProg, could keep a shared record of requests and reservations.';
const topic = /\bvprogs?\b|\bverifiable programs?\b/i;

export function publicModules() {
  return {
    name:'covex-public-modules',
    apply:'build',
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const path of Object.keys(chunk.modules)) {
          const id=path.replaceAll('\\','/').split('?')[0];
          if (restricted.test(id)) this.error('Offline-only module in '+chunk.fileName+' from '+id.split('/').pop());
        }
      }
    },
  };
}

export function inspectSite(root) {
  const found=[];
  let checked=0;
  let article=false;
  function walk(dir) {
    for (const name of readdirSync(dir)) {
      const file=join(dir,name);
      const path=relative(root,file).replaceAll('\\','/');
      const stat=lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('Unresolved public link '+path);
      if (restricted.test(path) || privateAsset.test(path) || topic.test(path) || /(?:^|\/)(?:offline-dist|research)(?:\/|$)/.test(path)) found.push(path);
      if (stat.isDirectory()) { walk(file); continue; }
      if (!stat.isFile()) throw new Error('Unknown entry '+path);
      if (!/\.(?:[cm]?js|css|html?|json|webmanifest|xml|txt|svg|map|md)$/i.test(name)) continue;
      checked++;
      let text=readFileSync(file,'utf8');
      if (operations.test(text) || privateAsset.test(text)) { found.push(path); continue; }
      // The former URL field must still be recognized and stripped. Its
      // name alone is not public copy or an executable project selector.
      if (/^assets\/StudioLanding-[\w-]+\.js$/.test(path)) {
        text=text.replace(/\.(?:has|delete)\(([`'"])vprog\1\)/g,'');
      }
      if (/^assets\/Roadmap-[\w-]+\.js$/.test(path) && text.includes('bigger-picture') &&
          text.indexOf(heading)>text.indexOf('bigger-picture') &&
          text.indexOf(explanation)>text.indexOf(heading) &&
          text.includes('A proof alone cannot settle a payment on mainnet.') &&
          text.includes('Each would need support in the network, compiler, simulator and wallet.')) {
        if (article) found.push(path);
        article=true;
        // Consume precisely one heading, one reviewed sentence and the legacy
        // read-only storage key. Further occurrences still fail the scan.
        text=text.replace(heading,'').replace(explanation,'').replace('^covex:studio-vprog:v1:[0-9a-f]{32}$','');
      }
      // Only the two dated source URLs in the read-only reference data.
      if (/^assets\/roadmap-[\w-]+\.js$/.test(path)) {
        text=text.replace(/https:\/\/github\.com\/kaspanet\/vprogs\/(?:tree|blob)\/[a-f0-9]{40}\b/g,'');
      }
      if (topic.test(text)) found.push(path);
    }
  }
  walk(root);
  if (!article) found.push('missing Roadmap explanation');
  if (found.length) throw new Error('Public research boundary failed for '+[...new Set(found)].join(', '));
  return {checked,article};
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(inspectSite(resolve(process.argv[2] || 'dist'))));
}
