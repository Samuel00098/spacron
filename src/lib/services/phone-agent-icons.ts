import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { AGENT_BRAND_KEYS, lookupAgentBrand, type AgentBrand } from '$lib/components/shared/agentBrands';
import { discoveredAgentBrand } from '$lib/components/shared/useAgentBrand';
import { getStructuredAgentEntries } from './structured-chat/agent-catalog';
import { getProviderBrand } from '$lib/components/shared/providerBrands';

type Icon = { uri: string; tint: boolean };

// Render the desktop mark itself so native clients need no SVG parser or logo table.
async function rasterize(brand: AgentBrand): Promise<Icon | null> {
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    flushSync(() => root.render(brand.mark));
    const svg = host.querySelector('svg');
    const mask = host.querySelector<HTMLElement>('.provider-brand-asset')?.style.maskImage;
    const image = new Image();
    if (svg) {
      svg.setAttribute('width', '128');
      svg.setAttribute('height', '128');
      svg.style.color = brand.color === 'mono' ? 'white' : brand.color;
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    } else {
      const path = host.querySelector('img')?.getAttribute('src') ?? mask?.match(/^url\(["']?([^"')]+)/)?.[1];
      if (!path || !/^(?:\/(?:agent|provider)-icons\/|data:image\/)/.test(path)) return null;
      image.src = path;
    }
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const scale = 128 / Math.max(image.naturalWidth, image.naturalHeight);
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    ctx.drawImage(image, (128-w)/2, (128-h)/2, w, h);
    if (mask && brand.color !== 'mono') {
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = brand.color;
      ctx.fillRect(0,0,128,128);
    }
    return {uri:canvas.toDataURL(), tint: Boolean(svg || mask) && brand.color === 'mono'};
  } finally {
    root.unmount();
  }
}

const bundled = new Map<string, Promise<Icon | null>>();
export async function phoneAgentIcons(providers: { provider:string; name:string }[], theme:'dark'|'light'='dark') {
  const icons: Record<string,Icon> = Object.create(null);
  for (const key of AGENT_BRAND_KEYS) {
    const brand = lookupAgentBrand(key, '');
    if (!brand) continue;
    if (!bundled.has(key)) bundled.set(key,rasterize(brand).catch(() => null));
    const icon = await bundled.get(key);
    if (icon) icons[key] = icon;
    else bundled.delete(key);
  }
  for (const {provider,name} of providers) {
    if (icons[provider]) continue;
    const icon = await rasterize(getProviderBrand(provider,name)).catch(() => null);
    if (icon) icons[provider] = icon;
  }
  for (const {command,name,installed} of getStructuredAgentEntries()) {
    if (!installed || lookupAgentBrand(command,name)) continue;
    const discovered = discoveredAgentBrand(command,name,theme);
    if (!discovered) continue;
    const icon = await rasterize(discovered).catch(()=>null);
    if (icon) icons[command] = icon;
  }
  return {icons};
}
