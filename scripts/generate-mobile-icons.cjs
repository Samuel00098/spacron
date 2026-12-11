// Run from the repo root with an installed @resvg/resvg-js module path as the
// first argument. The rasterizer is a build-time tool, not a mobile dependency.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { buildSync } = require('esbuild');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Resvg } = require(process.argv[2] || '@resvg/resvg-js');

function loadSource(entry) {
  const filename = path.resolve(entry);
  const { outputFiles } = buildSync({
    entryPoints: [filename], bundle: true, platform: 'node', packages: 'external',
    jsx: 'automatic', format: 'cjs', write: false,
  });
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = module.paths;
  compiled._compile(outputFiles[0].text, filename);
  return compiled.exports;
}

function imageUri(bytes, type = 'png') {
  return `data:image/${type};base64,${bytes.toString('base64')}`;
}

function raster(svg, color, size) {
  const markup = (svg.includes('xmlns=') ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'))
    .replace(/currentColor/g, color);
  return imageUri(new Resvg(markup, { fitTo: { mode: 'width', value: size } }).render().asPng());
}

const { PROJECT_SVG_ICONS, PROJECT_EMOJIS, ProjectSvgIcon } = loadSource('src/lib/components/shared/ProjectIcons.tsx');
const { AGENT_BRAND_KEYS, lookupAgentBrand } = loadSource('src/lib/components/shared/agentBrands.tsx');
const { BOT_AVATARS } = loadSource('src/lib/services/bots/avatars.ts');
const projects = PROJECT_SVG_ICONS.map(({ id, name }) => ({
  id, label: name, uri: raster(renderToStaticMarkup(createElement(ProjectSvgIcon, { name: id, size: 48 })), '#ffffff', 48),
}));
const agents = Object.fromEntries(AGENT_BRAND_KEYS.map((id) => {
  const { mark, color } = lookupAgentBrand(id, '');
  if (mark.type === 'img') {
    if (mark.props.src.startsWith('data:image/svg+xml,')) {
      return [id, { uri: raster(decodeURIComponent(mark.props.src.split(',')[1]), '#ffffff', 96), tint: false }];
    }
    return [id, { uri: imageUri(fs.readFileSync(path.join('static', mark.props.src))), tint: false }];
  }
  const tint = color === 'mono';
  return [id, { uri: raster(renderToStaticMarkup(mark), tint ? '#ffffff' : color, 96), tint }];
}));
const bots = BOT_AVATARS.map(({ id, label }) => ({
  id, label, uri: imageUri(fs.readFileSync(path.join('static', 'bot-avatars', `${id}.webp`)), 'webp'),
}));

fs.writeFileSync('mobile/src/brand-assets.generated.json', JSON.stringify({
  projects, emojis: PROJECT_EMOJIS, agents, bots,
}, null, 2) + '\n');
