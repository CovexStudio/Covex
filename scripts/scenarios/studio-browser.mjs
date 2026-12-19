// Dev-server UI plus the real native CLI. All API traffic is intercepted, even on failure.
import { strict as assert } from 'node:assert';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export async function browserChecks({root,local,createServer,projects,pack,load,importProject,network,replay}) {
  const pw=local('@playwright/test');
  const react=(await import(local.resolve('@vitejs/plugin-react'))).default;
  const tailwind=(await import(local.resolve('@tailwindcss/vite'))).default;
  const cacheDir=mkdtempSync(join(tmpdir(),'studio-lab-'));
  const server=await createServer({root,configFile:false,envDir:false,cacheDir,logLevel:'error',
    resolve:{alias:{'@':root+'src'}},
    plugins:[react(),tailwind(),{name:'fixture-origin',transformIndexHtml(html){
      return html.replaceAll('%SITE_ORIGIN%','http://127.0.0.1');
    }}],server:{host:'127.0.0.1',port:0,watch:null,hmr:false,ws:false}});
  try {
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    for(const browserName of (process.env.STUDIO_BROWSERS||'chromium').split(',')){
      assert.ok(['chromium','firefox','webkit'].includes(browserName));
      const browser=await pw[browserName].launch({
        executablePath:browserName==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined
      });
      try{
        for(const width of [1440,390]) {
          const p=await browser.newPage({viewport:{width,height:width===390?820:910},
            reducedMotion:'reduce',serviceWorkers:'block',hasTouch:width===390});
          p.setDefaultTimeout(9500);
          const receipts=[];
          let errors=0,unexpected=0,step='starting',id='setup';
          p.on('pageerror',()=>errors++);
          await p.routeWebSocket('**/*',ws=>ws.close());
          await p.route('**/*',async r=>{
            const req=r.request(),url=new URL(req.url());
            if(url.origin===origin&&req.method()==='POST'&&url.pathname.endsWith('/script/scenario')){
              try {
                const result=replay(req.postDataJSON());
                receipts.push(result);
                return r.fulfill({status:200,json:{context:'p2sh-v0-synthetic',result,broadcast:false}});
              }catch{errors++;return r.fulfill({status:400,json:{error:'invalid sample'}});}
            }
            if(req.method()!=='GET')unexpected++;
            if(url.origin!==origin||url.pathname.startsWith('/api/')||req.method()!=='GET')
              return r.fulfill({status:503,json:{error:'offline'}});
            return r.continue();
          });
          try {
            await p.goto(origin+'/design?view=test&start=vault');
            const studio=p.getByTestId('logic-studio');
            await studio.waitFor({timeout:30000});
            const btn=name=>studio.getByRole('button',{name,exact:true});
            const field=name=>studio.getByLabel(name,{exact:true});
            const menu=async show=>{
              const file=btn('File');
              if(await file.isVisible()&&((await file.getAttribute('aria-expanded'))==='true')!==show)
                await file.click();
            };
            for(const name of projects){
              id=name;
              const project=load(name);
              step='import';
              await menu(true);
              const [chooser]=await Promise.all([p.waitForEvent('filechooser'),btn('Import').click()]);
              await chooser.setFiles(pack+name+'.json');
              await pw.expect(field('Project name')).toHaveValue(project.name);
              await menu(false);
              const slots={'08-raw':['16','14'],'09-offline':['c0ffee']}[id];
              if(slots){
                step='public test inputs';
                await btn('Code').click();
                for(const [i,sample] of slots.entries())await field('Encoded test bytes').nth(i).fill(sample);
                await btn('Test').click();
              }
              for(const accepted of [true,false]){
                step=accepted?'positive':'negative';
                const count=receipts.length;
                if(id==='06-fallback')await field('Lock time').fill(accepted?'700000000':'699999999');
                else if(!accepted)await studio.getByRole('combobox',{name:'Test inputs'}).selectOption(slots?'missing':'signature');
                if(project.raw)await studio.getByRole('checkbox',{name:/My script and encoded/}).check();
                step+=' run';await btn('Run 1 case').click();
                step+=' check';await studio.locator('.sb-result').filter({hasText:accepted?'Accepted':'Rejected'}).waitFor();
                assert.equal(receipts.length,count+1);
                assert.equal(receipts.at(-1),accepted?'accepted':'rejected');
              }
              step='export';
              await menu(true);
              const [download]=await Promise.all([p.waitForEvent('download'),btn('Export').click()]);
              const exported=readFileSync(await download.path(),'utf8');
              assert.deepEqual(importProject(exported,network),project);
              await download.delete();
              await menu(false);
              step='layout';
              assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
              assert.equal(errors,0);
              assert.equal(unexpected,0);
            }
            console.log(browserName,width+'px',projects.length+' imports, '+receipts.length+
              ' matching native verdicts, '+projects.length+' clean exports');
          }catch(err){
            console.error(browserName,width,id,step,err.name,'native responses',receipts.length,
              'runtime/engine errors',errors,'unexpected writes',unexpected);
            throw err;
          }finally{await p.close();}
        }
      }finally{await browser.close();}
    }
  }finally{await server.close();rmSync(cacheDir,{recursive:true,force:true});}
}
