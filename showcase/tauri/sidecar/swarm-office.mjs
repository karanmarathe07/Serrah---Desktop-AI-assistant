import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { checkWrite } from './safety.mjs';

export function officeTool(agent, enabled, home = os.homedir()) {
  const cell = z.union([z.string().max(1000), z.number()]);
  const tool = {
    name: 'create_office_file',
    description: 'Write a new Excel workbook or PowerPoint deck in files/. For xlsx give rows including column headers. For pptx give slides with a title and up to six lines each. Include source URLs. Report the returned path with finish.',
    parameters: z.object({
      filename: z.string().regex(/^[a-zA-Z0-9 _-]{1,80}\.(xlsx|pptx)$/),
      rows: z.array(z.array(cell).min(1).max(24)).min(2).max(500).optional(),
      slides: z.array(z.object({title:z.string().max(80),lines:z.array(z.string().max(180)).min(1).max(6)})).min(1).max(40).optional(),
    }),
    async execute(args, ctx) {
      const {filename,rows,slides} = tool.parameters.parse(args);
      const dir = await fs.realpath(agent.dir);
      const folder = await fs.realpath(path.join(dir,'files'));
      const file = path.join(folder,filename);
      if (path.dirname(folder) !== dir || !enabled() || checkWrite(file,home,{readOnly:agent.readOnly}).level !== 'safe') throw Error('Output path unavailable.');
      let bytes;
      if (filename.endsWith('.xlsx') && rows) {
        const { default: Excel } = await import('exceljs');
        const book = new Excel.Workbook();
        const sheet = book.addWorksheet('Comparison',{views:[{state:'frozen',ySplit:1}]});
        // Preserve identifiers and leading zeroes. Convert numeric measures for sorting and calculations.
        sheet.addRows(rows.map((row,i)=>row.map((value,j)=>
          i && /cost|price|USD|tokens|rate/i.test(rows[0][j]) && typeof value === 'string' && /^(0|[1-9]\d*)(\.\d+)?$/.test(value) && value.length <= 15 ? Number(value) : value)));
        for (const column of sheet.columns) column.width = column.number === 1 ? 26 : 40;
        sheet.eachRow((row,i)=>{
          row.alignment = {vertical:'middle',wrapText:true};
          row.height = Math.max(32, ...row.values.slice(1).map(v=>18*Math.ceil(String(v).length/28)+12));
          row.font = {name:'Calibri',size:12,bold:i===1,color:{argb:i===1?'FFFFFFFF':'FF173347'}};
          row.eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:i===1?'FF124B60':i%2?'FFE3F4F2':'FFF5FAFC'}};});
        });
        bytes = await book.xlsx.writeBuffer();
      } else if (filename.endsWith('.pptx') && slides) {
        const {default: Presentation} = await import('pptxgenjs');
        const deck = new Presentation();
        deck.layout = 'LAYOUT_WIDE';
        for (const [i,item] of slides.entries()) {
          const slide = deck.addSlide();
          slide.background = {color:'102C40'};
          slide.addText(String(i+1).padStart(2,'0')+' / '+slides.length,{x:.65,y:.38,w:12,h:.3,fontSize:14,color:'63DCC9'});
          slide.addText(item.title,{x:.65,y:.86,w:12,h:.86,fontSize:32,bold:true,color:'FFFFFF',fit:'shrink'});
          item.lines.forEach((line,j)=>slide.addText(line,{x:.65,y:1.95+j*.85,w:12,h:.8,fontSize:18,color:'D8EAF1',fit:'shrink'}));
        }
        bytes = await deck.write({outputType:'nodebuffer'});
      } else throw Error('Supply rows for xlsx or slides for pptx.');
      ctx?.signal?.throwIfAborted();
      if (!enabled()) throw Error('Actions disabled.');
      await fs.writeFile(file,bytes,{flag:'wx'});
      return 'files/'+filename;
    }
  };
  return tool;
}
