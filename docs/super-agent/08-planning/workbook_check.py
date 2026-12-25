"""只读检查保存后的工作簿。标准库仅读取 XML，表格由 book.mjs 生成。"""
import json,math,sys
from collections import Counter
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as XML
from book_source import view
from planning import HERE,load

def require(value,reason):
    if not value:raise ValueError(reason)
def audit(b,path):
    pages=view(b);counts=Counter()
    def same(actual,v,addr):
        if type(v) in (int,float):
            require(type(actual) in (int,float) and math.isclose(actual,v,rel_tol=1e-11,abs_tol=1e-9),f'{addr} 数值差异 {actual} / {v}')
        else:require(actual==v,f'{addr} 文本不同 {str(actual)[:40]} / {str(v)[:40]}')
        counts['checked_cells']+=1
    with ZipFile(path)as z:
        require(not z.testzip(),'工作簿被截断')
        require(not any('externalLink'in f or 'vbaProject'in f for f in z.namelist()),'出现外部引用或宏')
        def read(name):return XML.fromstring(z.read('xl/'+name+'.xml'))
        sheets=read('workbook').find('{*}sheets')
        require([s.get('name')for s in sheets]==[p['name']for p in pages],'工作表不一致')
        sheet_paths={x.get('Id'):x.get('Target').removeprefix('/xl/')for x in XML.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
        ss=[''.join(n.text or '' for n in x.iterfind('.//{*}t'))for x in read('sharedStrings')]
        formats=read('styles')
        fm={int(x.get('numFmtId')):x.get('formatCode')for x in formats.findall('{*}numFmts/{*}numFmt')}
        codes=[int(x.get('numFmtId','0'))for x in formats.find('{*}cellXfs')]
        order='sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges scenarios autoFilter sortState dataConsolidate customSheetViews mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks customProperties cellWatches ignoredErrors smartTags drawing legacyDrawing legacyDrawingHF picture oleObjects controls webPublishItems tableParts extLst'.split()
        for index,(q,p)in enumerate(zip(sheets,pages),1):
            name=p['name'];right=chr(65+len(p['columns']))
            sheet=read(sheet_paths[q.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')][:-4])
            records=[x.tag.split('}')[-1]for x in sheet]
            require(records==sorted(records,key=order.index)and all(records.count(n)<=1 for n in records if n!='conditionalFormatting'),'XML 结构 '+name)
            mode=sheet.find('{*}sheetViews/{*}sheetView')
            panes=mode.findall('{*}pane')
            require(mode.get('showGridLines')=='0' and len(panes)==1 and panes[0].get('state')=='frozen'and int(panes[0].get('xSplit'))==p['frozen']and panes[0].get('ySplit')=='7','冻结窗格 '+name)
            require(float(sheet.find('{*}cols/{*}col').get('width'))==2,'导航列 '+name)
            cells={};formulas={};formats_by_cell={}
            for c in sheet.iterfind('{*}sheetData/{*}row/{*}c'):
                addr=c.get('r');v=c.findtext('{*}v');kind=c.get('t','n')
                require(kind!='e',name+addr+' 公式错误')
                f=c.find('{*}f')
                if f is not None:formulas[addr]='='+f.text
                if kind=='inlineStr':v=''.join(x.text or ''for x in c.iterfind('.//{*}t'))
                elif v is not None:
                    if kind=='s':v=ss[int(v)]
                    if kind=='n':v=float(v)
                cells[addr]=v
                formats_by_cell[addr]=fm.get(codes[int(c.get('s',0))])
            require(formulas==p['formulas'],name+' 公式不同')
            counts['formulas']+=len(formulas)
            for a,v in [('A2','x'),('B2',p['title']),('B3',name),('B5',p['note']),('A7','x')]:
                same(cells.get(a),v,name+a)
            require(not any(cells.get('A'+str(n))for n in [1,3,4,5,6]),'导航标记')
            for n,row in enumerate([p['columns'],*p['rows']],7):
                for i,v in enumerate(row,1):
                    col=chr(65+i);a=col+str(n)
                    same(cells.get(a),v,name+a)
                    if n>7 and v is not None:
                        for key,code in [('dates','yyyy-mm-dd'),('times','hh:mm'),('amounts','#,##0.00')]:
                            if col in p[key]:require(formats_by_cell[a]==code,f'{name} {a} {formats_by_cell[a]} / {code}')
            if index==1:
                for j,(k,v)in enumerate(p['notes'],13):
                    same(cells.get(f'B{j}'),k,name+'标签')
                    same(cells.get(f'C{j}'),v,name+'说明')
            else:
                table=read('tables/table'+str(index-1))
                require(table.get('ref')=='B7:'+right+str(len(p['rows'])+7)and table.find('{*}autoFilter')is not None,'筛选范围 '+name)
                require([v.get('name')for v in table.find('{*}tableColumns')]==p['columns'],'表头 '+name)
                counts['filtered_tables']+=1
            counted=max(int(row.get('r'))for row in sheet.find('{*}sheetData')if any(c.find('{*}v')is not None for c in row))
            require(counted==(17 if index==1 else 7+len(p['rows'])),'尾行 '+name)
            counts['worksheets']+=1
            counts['data_rows']+=len(p['rows'])
    return dict(counts)
if __name__=='__main__':
    print(json.dumps(audit(load(),Path(sys.argv[1])if len(sys.argv)>1 else HERE/'project-plan.xlsx'),indent=2))
