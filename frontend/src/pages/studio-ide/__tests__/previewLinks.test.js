import { afterEach, expect, it, vi } from 'vitest';
import { previewLinks } from '../previewLinks.js';

afterEach(() => vi.unstubAllGlobals());

it('copies the same deep link as the card after preview navigation', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator',{ clipboard:{writeText} });
  const route = { page:'index.html', params:{} };
  const origin = 'https://covex.invalid', id = 'ab'.repeat(32);
  const handlers = previewLinks({ origin, id, image:'card.png', current:() => route, notify:vi.fn() });
  const base = origin+'/covenant/e/'+id;
  expect(await handlers['page.link']({card:true})).toEqual({url:base,image:'card.png'});
  route.page = 'board.html';
  route.params = { level:'3', name:'North Ridge' };
  const card = await handlers['page.link']({card:true,params:route.params});
  expect(card.url).toBe(base+'?page=board&p.level=3&p.name=North+Ridge');
  expect(writeText).not.toHaveBeenCalled();
  expect(await handlers['page.share']({copy:true})).toEqual({...card,copied:true});
  expect(writeText).toHaveBeenCalledExactlyOnceWith(card.url);
  expect(await handlers['page.link']({page:'rules.html',params:{}})).toEqual({url:base+'?page=rules'});
});

it('keeps unpublished card reads silent and provides guidance on an explicit copy',async()=>{
  const notify=vi.fn(), writeText=vi.fn();
  vi.stubGlobal('navigator',{clipboard:{writeText}});
  const handlers=previewLinks({ origin:'https://covex.invalid',id:'',image:'',current:()=>({page:'index.html',params:{}}),notify });
  expect((await handlers['page.link']({card:true})).url).toBe('');
  expect(notify).not.toHaveBeenCalled();
  expect((await handlers['page.share']({copy:true})).copied).toBe(false);
  expect(writeText).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith('The address is available after publication.');
});
