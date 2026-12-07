// Builds app.js, one classic script, from the ES modules: LUNA on Windows loads Add Ons from
// file:// and will not run module scripts. Tests keep using the modules.
import fs from 'node:fs';
const strip = (src) => src.replace(/^import .*;\n/gm, '').replace(/^export (const|function|let) /gm, '$1 ');
const names = (src) => [...src.matchAll(/^export (?:const|function|let) (\w+)/gm)].map((m) => m[1]);
const logic = fs.readFileSync('logic.js', 'utf8');
const data = fs.readFileSync('profiles-data.js', 'utf8');
const lib = fs.readFileSync('lib-index.js', 'utf8');
const profiles = fs.readFileSync('profiles.js', 'utf8');
const i18n = fs.readFileSync('i18n.js', 'utf8');
const main = fs.readFileSync('main.js', 'utf8');
const out = `// Built by tools/bundle.mjs from logic.js, profiles-data.js, profiles.js and main.js: edit those.
(() => {
const L = (() => {
${strip(logic)}
return { ${names(logic).join(', ')} };
})();
${strip(data)}
${strip(lib)}
${strip(profiles)}
${strip(i18n)}
${strip(main)}
})();
`;
fs.writeFileSync('app.js', out);
console.log(`app.js: ${out.length} bytes`);
