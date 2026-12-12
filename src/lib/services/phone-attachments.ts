// Decode the whole selection before writing anything to the desktop or bot host.
export function phoneAttachments({photo, upload}: {photo?:unknown; upload?:unknown}) {
  const files = [];
  if (photo !== undefined) {
    if (typeof photo !== 'string' || photo.length > 150000 || !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(photo)) {
      throw new Error('Invalid phone photo.');
    }
    files.push({photo:true,name:'phone-'+crypto.randomUUID()+'.jpg',bytes:decode(photo)});
  }
  if (upload !== undefined) {
    const {name,data} = (upload ?? {}) as {name?:unknown; data?:unknown};
    if (typeof name !== 'string' || typeof data !== 'string' || !data || data.length>6990508)
      throw new Error('Invalid phone file.');
    const safeName = name.replace(/[^\p{L}\p{N}_. -]/gu,'_').replace(/\.{2,}/g,'_').slice(-60).trim() || 'attachment';
    const bytes = decode(data);
    if (!bytes.length || bytes.length>5*1024*1024) throw new Error('Invalid phone file.');
    files.push({photo:false,name:safeName,bytes});
  }
  return files;
}

function decode(data:string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i=0;i<bytes.length;i++) bytes[i]=binary.charCodeAt(i);
  return bytes;
}
