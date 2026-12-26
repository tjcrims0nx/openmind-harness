import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import type {Plugin} from 'vite';

// Keep the npm alert open: this guard is for the browser artifact, not the installed tree.
// Vite resolves /src/ against this frontend's configured root (including Windows).
const mathFallback='/src/rehype-tex-source.mjs';
const noBrowserKatex:Plugin={
 name:'omh-no-browser-katex',apply:'build',
 generateBundle(_options,bundle){
  for(const item of Object.values(bundle)){
   if(item.type!=='chunk')continue;
   for(const id of Object.keys(item.modules)){
    if(/(?:^|\/)node_modules\/katex\/.*\.[cm]?[jt]sx?(?:[?#]|$)/i.test(id.replaceAll('\\','/')))
     this.error('KaTeX JavaScript entered a browser chunk: '+item.fileName);
   }
  }
 }
};

// Development uses the existing OMH loopback dashboard; there is no fake AI
// endpoint and no provider credentials in the frontend bundle.
export default defineConfig({
 plugins:[react(),noBrowserKatex],
 resolve:{alias:[{find:/^rehype-katex$/,replacement:mathFallback}]},
 server:{host:'127.0.0.1',port:5180,strictPort:true,
  proxy:{'/api':{target:'http://127.0.0.1:4177',changeOrigin:true,
   configure(proxy){proxy.on('proxyReq',(request)=>{request.setHeader('Origin','http://127.0.0.1:4177');});}
  }}
 },
 build:{outDir:'dist',emptyOutDir:true}
});
