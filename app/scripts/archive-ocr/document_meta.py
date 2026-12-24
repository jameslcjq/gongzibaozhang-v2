"""Independent document-header and row geometry recognition.

This never infers the business year from a legal-reference or approval year.
All geometry is measured on the same EXIF-normalized, deskewed, rotated image
as the table OCR, so native decoder orientation cannot corrupt line checks.
"""
import re
import cv2 as cv
import numpy as np
from collections import Counter

TYPE_PATTERNS = [
    ('salary_standard', r'调整工资标准|工资标准调整|调标'),
    ('grade_promotion', r'每年一次晋级|年度晋级|正常晋级|薪级晋升'),
    ('probation_regular', r'工资定级|转正定级|初次定级|新参加工作|新进人员定级'),
    ('post_appointment', r'职称等级变动|职称变动|岗位等级变动|岗位变动|职务变动|职务调整'),
]
DATE = re.compile(r'(19\d{2}|20\d{2})年\s*(\d{1,2})月\s*(\d{1,2})日')
YM = re.compile(r'(19\d{2}|20\d{2})[年.\-/](\d{1,2})月?')
TITLE = re.compile(r'(?:事业单位|机关)?[^，。；:：\d]{0,18}(?:人员|工作人员)[^，。；:：]{0,35}(?:花名册|审批表)')
def norm(t):
    return re.sub(r'\s+','',str(t or '')).replace('（','(').replace('）',')')

def ocr_boxes(engine, im, x0=0, y0=0, max_width=2200):
    if not im.size:return []
    factor=min(1,max_width/im.shape[1])
    pic=cv.resize(im,(max(1,round(im.shape[1]*factor)),max(1,round(im.shape[0]*factor)))) if factor<1 else im
    result,_=engine(pic)
    out=[]
    for box,text,conf in (result or []):
        if not text or not np.isfinite(conf):continue
        x=[float(p[0])/factor+x0 for p in box];y=[float(p[1])/factor+y0 for p in box]
        out.append((min(x),min(y),max(x),max(y),norm(text),float(conf)))
    return out

def valid_date(m):
    try:
        import datetime
        return datetime.date(int(m[1]),int(m[2]),int(m[3])).isoformat()
    except:return ''

def extract_document(boxes, footer_boxes, width, height):
    texts=[t for x,y,r,b,t,c in boxes if c>=.75]
    title_candidates=[]
    for t in texts:
        if ('花名册' in t or '审批表' in t) and any(re.search(p,t) for _,p in TYPE_PATTERNS):
            title_candidates.append(t)
    title=max(title_candidates,key=len,default='')
    # A multiline title may be split by OCR. Join boxes in the same horizontal band.
    if not title:
        for q in boxes:
            if q[5]<.75 or not ('花名册' in q[4] or '审批表' in q[4]):continue
            related=sorted((p for p in boxes if abs((p[1]+p[3])/2-(q[1]+q[3])/2)<max(q[3]-q[1],12)),key=lambda p:p[0])
            maybe=''.join(p[4] for p in related)
            if any(re.search(p,maybe) for _,p in TYPE_PATTERNS):
                title=maybe[:100];break
    kinds=[k for k,p in TYPE_PATTERNS if re.search(p,title)]
    kind=kinds[0] if len(kinds)==1 else ''
    result={}
    units=set()
    for x,y,r,b,t,c in boxes:
        if c<.85 or y>height*.23:continue
        m=re.search(r'(?:所在)?单位[:：]\s*(.{2,60}?(?:高级中学|高中|初级中学|初中|小学|九年一贯制学校|学校))(?=$|[（(])',t)
        if m:units.add(m[1])
    if len(units)==1:result['unitName']=next(iter(units))
    if title and kind:
        result.update(title=title[:160],changeType=kind)
        # Explicit year in the title only. No year from legal reference, stamp or folder.
        years=set(int(x) for x in re.findall(r'(?<!\d)(19\d{2}|20\d{2})(?!\d)',title))
        if len(years)==1:result['explicitYear']=years.pop()
    # Printed pagination (top only); may be OCR split into two separate boxes.
    top=' '.join(t for x,y,r,b,t,c in boxes if y<height*.14 and x>width*.55 and c>=.75)
    m=re.search(r'共\s*(\d{1,3})\s*页\s*第\s*(\d{1,3})\s*页',top)
    if m and 1<=int(m[2])<=int(m[1])<=999:
        result.update(pageTotal=int(m[1]),pageNumber=int(m[2]))
    top_dates=set()
    for x,y,r,b,t,c in boxes:
        if x>width*.52 and c>=.80:
            top_dates.update(filter(None,(valid_date(m) for m in DATE.finditer(t))))
    bottom_dates=set()
    for x,y,r,b,t,c in footer_boxes:
        if c>=.80:bottom_dates.update(filter(None,(valid_date(m) for m in DATE.finditer(t))))
    both=top_dates&bottom_dates
    if len(both)==1:result['approvalDate']=next(iter(both))
    elif len(bottom_dates)==1 and not top_dates:result['approvalDate']=next(iter(bottom_dates))
    # Explicit backpay end month printed in header; never treat it as start month.
    for x,y,r,b,t,c in boxes:
        if x<width*.70 or c<.75 or not re.search(r'至(?:19|20)\d{2}',t):continue
        near=sorted((p for p in boxes if p[0]>=x-width*.025 and p[0]<=r+width*.023 and p[1]>=y-5 and p[1]<=b+height*.045 and p[5]>=.68),key=lambda p:(p[1],p[0]))
        tail=''.join(p[4] for p in near)
        m=re.search(r'至(19\d{2}|20\d{2})年?(\d{1,2})月?补发',tail)
        if not m:
            m=re.search(r'至(19\d{2}|20\d{2})年?(\d{1,2})月?',t) if any('补发' in p[4] for p in near) else None
        if m and 1<=int(m[2])<=12:
            result['backpayEndYm']=f'{int(m[1]):04d}-{int(m[2]):02d}';break
    return result

# Map printed header text into canonical field names without guessing salary values.
def header_label(s):
    s=norm(s)
    if not s:return ''
    patterns=[
        (r'^序号$|^序$','序号'),(r'人员编号|个人编号|工号','人员编号'),(r'^姓名$','姓名'),(r'^性别$','性别'),
        (r'参加工作|工作时间|入职时间','工作时间'),(r'工作年限|工龄','工作年限'),(r'应计学龄|学龄','应计学龄'),
        (r'最高学历|学历','最高学历'),(r'教护龄|教龄','教护龄'),(r'提高10|提高百分之十','提高10%'),(r'上年考核|年度考核|考核','上年考核'),
        (r'月增资|增资额','月增资额'),(r'起薪年月|执行年月|执行时间','起薪年月'),(r'起薪时间','起薪时间'),
        (r'补发月数|^月数$','补发月数'),(r'补发金额|^金额$','补发金额'),
        (r'义教津贴','义教津贴'),(r'岗位津贴','岗位津贴'),(r'义教补贴','义教补贴'),(r'生活补贴','生活补贴'),
        (r'见习工资|试用工资','见习工资'),(r'岗位工资|职务工资','岗位工资'),(r'薪级工资|级别工资','薪级工资'),
        (r'岗位等级|岗位职级|^岗位$','岗位等级'),(r'^薪级$|^薪级等级$','薪级'),(r'^小计$|工资合计','小计'),
    ]
    for p,v in patterns:
        if re.search(p,s):return v
    return ''

def printed_headings(boxes, xs, band_top, fallback):
    """Map actual printed leaf headings and parent bands; column count is not a template."""
    if len(xs)<2:return fallback,False
    n=len(xs)-1
    title_bottom=max((b for x,y,r,b,t,c in boxes if ('花名册' in t or '审批表' in t) and c>=.75),default=0)
    parts=[[] for _ in range(n)]
    parents=[]
    for x,y,r,b,t,c in boxes:
        t=norm(t)
        if c<.68 or y<title_bottom or (y+b)/2>=band_top+3:continue
        if re.search(r'花名册|审批表|^单位[:：]',t):continue
        side='变动前' if re.search(r'^(?:变动前|调整前|原)(?:工资|工资标准)?$',t) else '变动后' if re.search(r'^(?:变动后|调整后|新)(?:工资|工资标准)?$',t) else ''
        if side:
            parents.append(((x+r)/2,side));continue
        center=(x+r)/2
        for j,(l,rr) in enumerate(zip(xs,xs[1:])):
            if l<=center<=rr and (r-x)<=1.5*(rr-l):
                parts[j].append((y,x,t));break
    parsed=[header_label(''.join(t for y,x,t in sorted(p))) for p in parts]
    recognized=sum(bool(x) for x in parsed)
    out=[p or f'列{i+1}' for i,p in enumerate(parsed)]
    if parsed.count('姓名')!=1:return out,False
    salary={'小计','岗位等级','岗位工资','薪级','薪级工资','见习工资','义教津贴','义教补贴','岗位津贴','生活补贴'}
    repeated=['岗位工资','薪级工资','薪级','岗位等级','小计']
    # All possible divisions must be consistent with repeated leaves and parent centers.
    # Identifying a unique semantic mapping is stronger than choosing a physical split.
    salary_ids=[i for i,v in enumerate(parsed) if v in salary]
    mappings=set()
    if salary_ids:
        start=min(salary_ids)
        # A single ungrouped post level may be shared before the salary blocks.
        if parsed[start]=='岗位等级' and parsed.count('岗位等级')==1:start+=1
        end=max(salary_ids)+1
        for cut in range(start+1,end):
            if any(len([i for i,v in enumerate(parsed) if v==role])>2 for role in repeated):continue
            if any(len(ids)==2 and not(ids[0]<cut<=ids[1]) for role in repeated for ids in [[i for i,v in enumerate(parsed) if v==role]]):continue
            if any(side=='变动前' and cx>=xs[cut] or side=='变动后' and cx<xs[cut] for cx,side in parents):continue
            left=[v for v in parsed[start:cut] if v in salary];right=[v for v in parsed[cut:end] if v in salary]
            if not any(v in left for v in ('岗位工资','薪级工资','见习工资')) or not any(v in right for v in ('岗位工资','薪级工资','见习工资')):continue
            if len(left)!=len(set(left)) or len(right)!=len(set(right)):continue
            candidate=tuple(('变动前' if i<cut else '变动后')+v if start<=i<end and v in salary else out[i] for i,v in enumerate(parsed))
            mappings.add(candidate)
    if len(mappings)==1:
        out=list(next(iter(mappings)))
        return out,recognized==n
    # One-sided new-hire roster is accepted only by actual printed parent evidence.
    if parents and all(side=='变动后' for _,side in parents) and all(parsed.count(v)<=1 for v in repeated) and any(v in parsed for v in ('岗位工资','见习工资')):
        return ['变动后'+v if v in salary else out[i] for i,v in enumerate(parsed)],recognized==n
    return out,False

def fill_header_gaps(fields,rows):
    fields=list(fields)
    for i,field in enumerate(fields):
        if not re.fullmatch(r'列\d+',field):continue
        values=[norm(r[i]) for r in rows if len(r)>i and norm(r[i]) and norm(r[i]) not in ('-','--','—')]
        if len(values)<2:continue
        prev=fields[i-1] if i>0 else ''
        nxt=fields[i+1] if i+1<len(fields) else ''
        def mostly(pattern):return sum(bool(re.fullmatch(pattern,v)) for v in values)/len(values)>=.85
        if i==0 and nxt=='人员编号' and mostly(r'\d{1,4}'):
            nums=[int(v) for v in values if v.isdigit()]
            if len(nums)>=2 and all(0<b-a<=2 for a,b in zip(nums,nums[1:])):fields[i]='序号'
        elif prev in ('姓名','性别') and nxt in ('工作年限','应计学龄','最高学历') and mostly(r'(?:19|20)\d{2}[.\-/年]\d{1,2}月?'):
            fields[i]='工作时间'
        elif prev=='工作时间' and nxt in ('应计学龄','最高学历') and mostly(r'\d{1,2}年'):
            fields[i]='工作年限'
    return fields,all(not re.fullmatch(r'列\d+',f) for f in fields)

def merged_name_links(im,xs,bands,rows,fields):
    if '姓名' not in fields or len(xs)!=len(fields)+1:return []
    ni=fields.index('姓名');ii=fields.index('人员编号') if '人员编号' in fields else -1
    serial=fields.index('序号') if '序号' in fields else -1
    gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY);h,w=gray.shape
    def blank(v):return not norm(v) or re.fullmatch(r'[-—–_－=~·•.]+',norm(v))
    def coverage(y,lo,hi):
        lo=max(0,min(w-1,round(lo+4)));hi=max(lo+1,min(w,round(hi-4)))
        yy=max(0,min(h-1,round(y)));cut=gray[max(0,yy-3):min(h,yy+4),lo:hi]
        return float((cut<155).mean(axis=1).max()) if cut.size else 1
    links=[]
    for i in range(min(len(bands),len(rows))-1):
        a,b=rows[i],rows[i+1]
        if len(a)!=len(fields) or len(b)!=len(fields) or not blank(a[ni]) or blank(b[ni]):continue
        if ii>=0 and not blank(a[ii]) and not blank(b[ii]) and norm(a[ii])!=norm(b[ii]):continue
        if serial>=0 and not blank(a[serial]) and not blank(b[serial]) and norm(a[serial])!=norm(b[serial]):continue
        y=(bands[i][1]+bands[i+1][0])/2
        if abs(bands[i][1]-bands[i+1][0])>5:continue
        if coverage(y,xs[ni],xs[ni+1])>.18:continue
        if ii>=0 and coverage(y,xs[ii],xs[ii+1])>.22:continue
        # A genuine horizontal rule elsewhere must exist; lack of any line is not evidence.
        if coverage(y,xs[min(ni+2,len(fields)-1)],xs[-1])<.45:continue
        links.append({'rowIndex':i,'nameRowIndex':i+1})
    return links

def fallback_template(kind,n,rows,old):
    # The scanned standard-adjustment form has 23 printed columns; missing
    # leftmost serial/ID or added gender must be verified by column values.
    ids=['序号','人员编号','姓名','工作时间','工作年限','应计学龄','最高学历','岗位等级','起薪时间']
    block=['小计','岗位工资','见习工资','薪级','薪级工资']
    tail=['月增资额','起薪年月','补发月数','补发金额']
    if kind=='salary_standard':
        candidates=[]
        for prefix in (ids,ids[:1]+ids[2:],ids[1:],ids[2:],ids[:3]+['性别']+ids[3:]):
            fields=prefix+[a+t for a in ['变动前','变动后'] for t in block]+tail
            if len(fields)==n:candidates.append(fields)
    elif kind=='grade_promotion':
        prefixes=[['序号','人员编号','姓名','性别','工作时间','工作年限','最高学历','岗位','上年考核'],
                  ['序号','人员编号','姓名','性别','工作时间','工作年限','应计学龄','最高学历','岗位','上年考核'],
                  ['序号','人员编号','姓名','性别','工作时间','工作年限','应计学龄','最高学历','教护龄','提高10%','岗位','上年考核']]
        sal=['小计','岗位工资','薪级','薪级工资','义教津贴','义教补贴']
        candidates=[]
        for prefix in prefixes:
            for suffix in (['月增资额','补发月数','补发金额'],tail):
                fields=prefix+[a+t for a in ['变动前','变动后'] for t in sal]+suffix
                if len(fields)==n:candidates.append(fields)
    else:return old,False
    def score(fields):
        v=0;checks=0
        for row in rows:
            if len(row)!=n:continue
            name=norm(row[fields.index('姓名')])
            if not re.fullmatch(r'[\u3400-\u9fff·]{2,5}',name):continue
            def val(h):return norm(row[fields.index(h)]) if h in fields else ''
            if '人员编号' in fields:
                checks+=1;v+=int(bool(re.fullmatch(r'\d{3,8}',val('人员编号'))))
            if '工作时间' in fields:
                checks+=1;v+=int(bool(YM.search(val('工作时间'))))
            h='岗位等级' if '岗位等级' in fields else '岗位'
            checks+=1;v+=int(bool(re.search(r'专技|管理|工勤|见习|试用|\d{1,2}级',val(h))))
            if '起薪年月' in fields:
                checks+=1;v+=int(bool(YM.search(val('起薪年月'))))
            if '上年考核' in fields:
                # Some current forms do not print a separate assessment. A different
                # cell value vetoes this fallback rather than being re-labelled.
                checks+=1;v+=int(bool(re.search(r'合格|优秀|称职|基本|考核',val('上年考核'))))
            for h in ['变动前小计','变动后小计','月增资额']:
                checks+=1;v+=int(bool(re.fullmatch(r'[0-9]+(?:\.\d+)?',val(h))))
        return v/checks if checks>=5 else 0
    ranked=sorted(((score(f),f) for f in candidates),key=lambda q:q[0],reverse=True)
    if ranked and ranked[0][0]>=.90 and (len(ranked)==1 or ranked[0][0]-ranked[1][0]>=.10):return ranked[0][1],True
    return old,False

def detect_strike(im,xs,bands,warnings):
    # Identical normalized geometry to OCR, no EXIF disagreement or skew mismatch.
    gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY);h,w=gray.shape
    if len(xs)<2:return []
    l=max(0,min(w-1,int(xs[0])));r=max(l+1,min(w-1,int(xs[-1])));span=r-l
    step=2 if span>1200 else 1;maxgap=2 if step==2 else 3;total=span//step+1;out=[]
    for i,(a,b) in enumerate(bands):
        if i<len(warnings) and re.search('划掉|作废|删除线',warnings[i] or ''):out.append(i);continue
        a=max(0,min(h-1,int(a)));b=max(a+1,min(h-1,int(b)));rh=b-a
        if rh<6 or span<40:continue
        top=a+max(2,int(rh*.28));bottom=a+min(rh-2,int(np.ceil(rh*.72)))
        if bottom<=top:continue
        samples=gray[top:bottom+1:max(1,(bottom-top)//4),l:r+1:max(4,span//40)].ravel()
        bg=int(np.sort(samples)[int(len(samples)*.8)]) if len(samples) else 240
        threshold=min(165,max(85,round(bg-52)))
        mask=gray[top:bottom+1,l:r+1:step]<=threshold
        extended=mask.copy();extended[1:]|=mask[:-1];extended[:-1]|=mask[1:]
        best=0
        for line in extended:
            ids=np.flatnonzero(line)
            if len(ids):
                for g in np.split(ids,np.flatnonzero(np.diff(ids)>maxgap+1)+1):
                    if len(g):best=max(best,g[-1]-g[0]+1)
        if best/total>=.42:out.append(i)
    return out

def analyze_document(engine,im,xs,bands,rows,warnings,old_headings):
    h,w=im.shape[:2]
    first=min((a for a,b in bands),default=int(h*.25))
    pitch=max(10,int(np.median([b-a for a,b in bands]))) if bands else max(10,int(h*.035))
    # Header top-right and centered title may extend beyond the first detected band;
    # keep body tokens out of header mapping by the explicit band boundary.
    top=min(h,max(int(h*.29),first+pitch))
    top_boxes=ocr_boxes(engine,im[:top],max_width=2200)
    end=max((b for a,b in bands),default=int(h*.78))
    foot=max(int(h*.64),min(int(h*.90),end+3))
    footer_boxes=ocr_boxes(engine,im[foot:],y0=foot,max_width=1800)
    doc=extract_document(top_boxes,footer_boxes,w,h)
    fields,verified=printed_headings(top_boxes,xs,first,old_headings) if bands else (old_headings,False)
    # Targeted retry on the actual header at native resolution, confined to the pre-body region.
    if bands and not verified and doc.get('changeType') and first>30:
        retry_boxes=ocr_boxes(engine,im[:first],max_width=4400)
        second,second_verified=printed_headings(retry_boxes,xs,first,old_headings)
        if second_verified:fields,verified=second,True
        elif sum(not re.fullmatch(r'列\d+',f) for f in second)>sum(not re.fullmatch(r'列\d+',f) for f in fields):
            fields=second
        # Whole-header OCR can merge adjacent leaf captions into one long box.
        # Re-read only unresolved physical cells in the observed leaf-heading band.
        # No salary amount, column count, or expected template is used to invent a label.
        unknown=[i for i,f in enumerate(fields) if re.fullmatch(r'列\d+',f)]
        if not verified and 0<len(unknown)<=12 and len(fields)==len(xs)-1 and len(unknown)<=len(fields)//2:
            leaf_y=[(y+b)/2 for x,y,r,b,t,c in retry_boxes if c>=.75 and header_label(t) and (y+b)/2<first]
            mid=float(np.median(leaf_y)) if leaf_y else first-pitch*.55
            y0=max(0,int(mid-pitch*.8)); y1=min(first-2,int(mid+pitch*.9))
            additional=[]
            for i in unknown:
                l,r=xs[i],xs[i+1]
                pad=max(2,int((r-l)*.04))
                tile=im[y0:y1,l+pad:r-pad]
                if not tile.size:continue
                scale=2
                enlarged=cv.resize(tile,None,fx=scale,fy=scale,interpolation=cv.INTER_CUBIC)
                observed=ocr_boxes(engine,enlarged,max_width=1600)
                tokens=[(y,x,t,c) for x,y,rr,b,t,c in observed if c>=.82]
                if not tokens:continue
                label=header_label(''.join(t for y,x,t,c in sorted(tokens)))
                if label and all(not header_label(t) or header_label(t)==label for _,_,t,_ in tokens):
                    additional.append((l+pad,y0,r-pad,y1,label,min(c for _,_,_,c in tokens)))
            if additional:
                cropped,cropped_verified=printed_headings(retry_boxes+additional,xs,first,old_headings)
                if cropped_verified or sum(not re.fullmatch(r'列\d+',f) for f in cropped)>sum(not re.fullmatch(r'列\d+',f) for f in fields):
                    fields,verified=cropped,cropped_verified
    # Verifying every printed heading is not enough: independently validate representative row types.
    if verified:
        name_index=fields.index('姓名') if '姓名' in fields else -1
        amount_indices=[i for i,f in enumerate(fields) if re.search(r'岗位工资|薪级工资|见习工资|小计|月增资',f)]
        good=0
        for row in rows:
            if len(row)!=len(fields) or name_index<0:continue
            name=norm(row[name_index])
            if not re.fullmatch(r'[\u3400-\u9fff·]{2,12}',name) or re.search(r'姓名|合计|小计|总计',name):continue
            amounts=sum(bool(re.fullmatch(r'\d{2,6}(?:\.\d{1,2})?',norm(row[i]))) for i in amount_indices)
            if amounts>=2:good+=1
        verified=bool(doc.get('changeType') and len(amount_indices)>=2 and good>=min(2,len(rows)) and good*2>=max(1,len(rows)-1))
    # Unknown printed columns and ambiguous group boundaries stay pending. Never verify a fixed-count fallback.
    return doc,fields,verified,detect_strike(im,xs,bands,warnings),merged_name_links(im,xs,bands,rows,fields) if verified else []
