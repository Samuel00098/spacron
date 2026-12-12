import { expect, it } from 'vitest';
import { phoneAttachments } from './phone-attachments';

it('decodes both attachments in order for the bot host',()=>{
  const files = phoneAttachments({photo:'/9j/AAAA',upload:{name:'report.pdf',data:'AP8='}});
  expect(files[0].name).toMatch(/\.jpg$/);
  expect(files[0].photo).toBe(true);
  expect(files[1]).toEqual({name:'report.pdf',photo:false,bytes:new Uint8Array([0,255])});
  expect(phoneAttachments({})).toEqual([]);
});

it('rejects invalid uploads before sending the bot prompt',()=>{
  expect(()=>phoneAttachments({photo:'not-a-photo'})).toThrow();
  expect(()=>phoneAttachments({upload:{name:'test',data:'?'}})).toThrow();
  expect(()=>phoneAttachments({upload:{name:'test',data:'A'.repeat(6990508)}})).toThrow();
});
