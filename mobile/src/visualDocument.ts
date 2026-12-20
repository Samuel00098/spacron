import type { Theme } from './theme';

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function formatVisualTitle(file: string, title?: string | null): string {
  if (title?.trim()) return title.trim();
  return file.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function themeCss(t: Theme, inline: boolean): string {
  const dark = t.isDark;
  // Let the first line wrap around the native expand button.
  const corner = inline ? 'body::before{content:"";float:right;width:36px;height:34px}' : '';
  const accent = dark ? '#7C6AF7' : '#5B4CE6';
  const vars: Record<string, string> = {
    'color-scheme': dark ? 'dark' : 'light',
    '--background': t.card,
    '--foreground': t.text,
    '--card': t.card,
    '--card-foreground': t.text,
    '--popover': t.raised,
    '--popover-foreground': t.text,
    '--primary': accent,
    '--primary-foreground': '#ffffff',
    '--secondary': t.raised,
    '--secondary-foreground': t.text,
    '--muted': t.raised,
    '--muted-foreground': t.textSecondary,
    '--accent': accent,
    '--accent-foreground': '#ffffff',
    '--destructive': t.error,
    '--destructive-foreground': '#ffffff',
    '--border': t.borderStrong,
    '--input': t.borderStrong,
    '--ring': accent,
    '--radius': '14px',
    '--font-sans': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--font-mono': 'ui-monospace, Menlo, Consolas, monospace',
    '--success': '#10b981',
    '--success-foreground': dark ? '#34d399' : '#047857',
    '--info': '#3b82f6',
    '--info-foreground': dark ? '#60a5fa' : '#1d4ed8',
    '--warning': dark ? '#fbbf24' : '#b45309',
    '--code-background': t.raised,
    '--chart-1': dark ? '#2dd4bf' : '#0d9488',
    '--chart-2': dark ? '#fbbf24' : '#d97706',
    '--chart-3': dark ? '#c084fc' : '#9333ea',
    '--chart-4': dark ? '#fb7185' : '#e11d48',
    '--chart-5': dark ? '#a3e635' : '#65a30d',
    '--chart-6': dark ? '#60a5fa' : '#2563eb',
  };
  const decls = Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
  return `<style id="spacron-mobile-theme">:root{${decls}}html,body{background:${t.card};color:${t.text};font-family:var(--font-sans);margin:0;box-sizing:border-box;-webkit-text-size-adjust:100%}*,*::before,*::after{box-sizing:border-box}${corner}body{display:flow-root;padding:14px;font-size:15px;line-height:1.5;overflow-wrap:break-word}
:where(img,svg,canvas,video,button,input,select,textarea){max-width:100%}
:where(button,input,select,textarea){font:inherit;color:inherit;accent-color:var(--accent)}
:where(button,select,input:not([type=checkbox],[type=radio])){min-height:44px;background:var(--muted);border:1px solid var(--border);border-radius:10px;padding:6px 10px}
:where(input[type=checkbox],input[type=radio]){width:20px;height:20px}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
:where(pre){overflow-x:auto}[data-spacron="grid"]{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:10px}
[data-spacron="step"]{padding:14px;border:1px solid var(--border,#7776);border-radius:12px;text-align:center;min-width:0}
[data-spacron="chips"]{display:flex;flex-wrap:wrap;gap:8px}
[data-spacron="chips"]>*{padding:6px 10px;border-radius:8px;background:var(--muted,#8882);max-width:100%}
[data-spacron="checklist"] label{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer}
[data-spacron="checklist"] input{flex:none;accent-color:var(--success,#15975b);width:20px;height:20px}
[data-spacron="checklist"] label:has(input:checked){text-decoration:line-through;color:var(--muted-foreground,#888)}
[data-spacron="checklist"] progress{width:100%;height:12px;accent-color:var(--success,#15975b)}
</style>`;
}

const bridge = `<script>
(function(){
  window.spacron={compose(text){
    if(navigator.userActivation?.isActive)
      parent.postMessage({compose:String(text??'').slice(0,4000)},'*');
  }};
  const controls = () => Array.from(document.querySelectorAll('input[type=checkbox],input[type=radio],input[type=range],select:not([multiple])')).slice(0,128);
  const read = el => el.type==='range' ? el.valueAsNumber : el.tagName==='SELECT' ? el.selectedIndex : el.checked;
  let restoring=false;
  addEventListener('message', e => {
    if(e.source!==parent || !Array.isArray(e.data?.restore)) return;
    restoring=true;
    controls().forEach((el,i)=>{
      const v=e.data.restore[i];
      if(typeof read(el)!==typeof v || read(el)===v) return;
      if(el.type==='range') el.valueAsNumber=v;
      else if(el.tagName==='SELECT') el.selectedIndex=v;
      else el.checked=v;
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    });
    restoring=false;
  });
  document.addEventListener('change', e=>{
    if(!restoring && e.isTrusted && controls().includes(e.target))
      parent.postMessage({controls:controls().map(read)},'*');
  },true);
  window.addEventListener('load',()=>parent.postMessage({ready:true},'*'));
})();
</script>`;

// Root scrollHeight includes the viewport and prevents shrinking after a resize.
const HEIGHT_BRIDGE_SCRIPT = `<script>
(function(){
  let last=0, frame=0;
  function measure(){
    frame=0;
    const b=document.body, style=getComputedStyle(b);
    const height=Math.ceil(b.getBoundingClientRect().height+parseFloat(style.marginTop)+parseFloat(style.marginBottom));
    if(height>0 && Math.abs(height-last)>1){
      last=height;
      parent.postMessage({height},'*');
    }
  }
  function schedule(){ if(!frame) frame=requestAnimationFrame(measure); }
  new ResizeObserver(schedule).observe(document.body,{box:'border-box'});
  addEventListener('load',schedule);
  addEventListener('resize',schedule);
  schedule();
})();
</script>`;

/** Build a strictly sandboxed HTML wrapper with Spacron theme tokens and optional auto-height reporting. */
export function buildVisualDocument(html: string, theme: Theme, options: { interactive: boolean; measureHeight?: boolean; page?: boolean }): string {
  const csp = options.interactive
    ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'"
    : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  const headInject = `<meta name="viewport" content="width=device-width, initial-scale=1">${options.page ? '' : themeCss(theme, !!options.measureHeight)}`;
  const tailInject = options.interactive && options.measureHeight ? HEIGHT_BRIDGE_SCRIPT : '';
  const inner = `<meta http-equiv="Content-Security-Policy" content="${csp}">${headInject}${options.interactive && !options.page ? bridge : ''}${html}${tailInject}`;
  const sandbox = options.interactive ? 'allow-scripts' : '';
  const parentBridge = options.interactive ? `<script>
    addEventListener('message',e=>{
      if(e.source!==document.querySelector('iframe')?.contentWindow || !e.data) return;
      const {height,controls,ready,compose}=e.data;
      if(typeof compose==='string' && navigator.userActivation?.isActive)
        window.ReactNativeWebView?.postMessage(JSON.stringify({compose:compose.slice(0,4000)}));
      if(ready || Number.isFinite(height) || Array.isArray(controls))
        window.ReactNativeWebView?.postMessage(JSON.stringify({height,controls,ready}));
    });
  </script>` : '';
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;padding:0;width:100%;height:100%;background:${theme.card};overflow:hidden}iframe{position:fixed;inset:0;width:100%;height:100%;border:0;background:${theme.card}}</style>${parentBridge}</head><body><iframe sandbox="${sandbox}" srcdoc="${escapeAttr(inner)}"></iframe></body></html>`;
}
