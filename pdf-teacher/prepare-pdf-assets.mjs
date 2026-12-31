import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('public/pdfjs',{recursive:true});
for(const dir of ['cmaps','standard_fonts'])cpSync('node_modules/pdfjs-dist/'+dir,'public/pdfjs/'+dir,{recursive:true});
