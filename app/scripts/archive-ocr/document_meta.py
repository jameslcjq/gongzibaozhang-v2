"""Independent document-header and row geometry recognition.

This never infers the business year from a legal-reference or approval year.
All geometry is measured on the same EXIF-normalized, deskewed, rotated image
as the table OCR, so native decoder orientation cannot corrupt line checks.
"""
import re
from contextlib import contextmanager
import cv2 as cv
import numpy as np
from collections import Counter

TYPE_PATTERNS = [
    ('salary_standard', r'调整工资标准|工资标准调整|调标'),
    ('grade_promotion', r'每年一次晋级|年度晋级|正常晋级|薪级晋升'),
    ('probation_regular', r'工资定级|转正定级|初次定级|新参加工作|新进人员定级'),
    ('post_appointment', r'职称等级变动|职称变动|专技等级变动|专业技术等级变动|岗位等级变动|岗位变动|职务变动|职务调整'),
]
DATE = re.compile(r'(19\d{2}|20\d{2})年\s*(\d{1,2})月\s*(\d{1,2})日')
YM = re.compile(r'(19\d{2}|20\d{2})[年.\-/](\d{1,2})月?')
TITLE = re.compile(r'(?:事业单位|机关)?[^，。；:：\d]{0,18}(?:人员|工作人员)[^，。；:：]{0,35}(?:花名册|审批表)')
def norm(t):
    return re.sub(r'\s+','',str(t or '')).replace('（','(').replace('）',')')

@contextmanager
def _det_profile(engine, max_side_len=None, det_limit_type=None, det_limit_side_len=None):
    text_det = getattr(engine, 'text_det', None)
    orig_get_pre = getattr(text_det, 'get_preprocess', None) if text_det is not None else None
    orig_max_side = getattr(engine, 'max_side_len', None)
    if max_side_len is not None and orig_max_side is not None:
        engine.max_side_len = int(max_side_len)
    if orig_get_pre is not None and (det_limit_type is not None or det_limit_side_len is not None):
        def _custom_get_pre(_max_wh):
            sample_pre = orig_get_pre(_max_wh)
            return type(sample_pre)(
                int(det_limit_side_len if det_limit_side_len is not None else sample_pre.limit_side_len),
                det_limit_type if det_limit_type is not None else sample_pre.limit_type,
                sample_pre.mean,
                sample_pre.std,
            )
        text_det.get_preprocess = _custom_get_pre
    try:
        yield
    finally:
        if orig_max_side is not None:
            engine.max_side_len = orig_max_side
        if orig_get_pre is not None:
            text_det.get_preprocess = orig_get_pre

def ocr_boxes(engine, im, x0=0, y0=0, max_width=2200, det_limit_type=None, det_limit_side_len=None, max_side_len=None):
    if not im.size:return []
    factor=min(1.0,max_width/im.shape[1])
    pic=cv.resize(im,(max(1,round(im.shape[1]*factor)),max(1,round(im.shape[0]*factor)))) if factor<1 else im
    # Brighten dark phone-photo strips before RapidOCR so faint printed headings read cleanly.
    ch=pic[:,:,2] if pic.ndim==3 else pic
    p85=float(np.percentile(ch,85)) if ch.size else 255.0
    if 30.0<p85<180.0:
        pic=np.clip(pic.astype(np.float32)*(220.0/p85),0,255).astype(np.uint8)
    with _det_profile(engine, max_side_len=max_side_len, det_limit_type=det_limit_type, det_limit_side_len=det_limit_side_len):
        if hasattr(engine, 'use_cls'):
            result,_=engine(pic, use_cls=False)
        else:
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
    if title:
        # Trim trailing red-stamp characters accidentally concatenated after 花名册/审批表.
        m_end = re.search(r'(?:花名册|审批表)', title)
        if m_end:
            title = title[:m_end.end()]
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
        (r'参加工作|工作时间|入职时间','工作时间'),(r'工作年限|工龄','工作年限'),(r'应计学龄|学龄','应计学龄'),(r'工作间断|间断工龄','工作间断'),
        (r'变动时间|变动年月','变动时间'),
        (r'最高学历|学历','最高学历'),(r'教护龄|教龄','教护龄'),(r'提高10|提高百分之十','提高10%'),(r'上年考核|年度考核|考核','上年考核'),
        (r'月增资|增资额','月增资额'),(r'起薪年月|执行年月|执行时间','起薪年月'),(r'起薪时间','起薪时间'),
        (r'补发月数|^月数$','补发月数'),(r'补发金额','补发金额'),
        (r'义教津贴\s*[1一①]','义教津贴1'),(r'义教津贴\s*[2二②]','义教津贴2'),
        (r'义教津贴','义教津贴'),(r'岗位津贴','岗位津贴'),(r'义教补贴','义教补贴'),(r'生活补贴','生活补贴'),
        (r'见习工资|试用工资','见习工资'),(r'岗位工资|职务工资','岗位工资'),(r'薪级工资|级别工资','薪级工资'),
        (r'岗位等级|岗位职级|工资职级|^岗位$','岗位等级'),(r'^薪级$|^薪级等级$','薪级'),(r'^小计$|工资合计','小计'),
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
        # Handle OCR merging adjacent "人员编号" + "姓名" across two adjacent columns.
        if re.fullmatch(r'(?:人员编号|个人编号|工号)姓名',t):
            split_done=False
            for j in range(n-1):
                w0=xs[j+1]-xs[j];w1=xs[j+2]-xs[j+1]
                left_ok=(j==0) or (x>=xs[j]-w0*.5)
                right_ok=(j+2==len(xs)-1) or (r<=xs[j+2]+w1*.5)
                if left_ok and right_ok and x<xs[j+1]<r:
                    parts[j].append((y,x,'人员编号'))
                    parts[j+1].append((y,xs[j+1],'姓名'))
                    split_done=True;break
            if split_done:continue
        center=(x+r)/2
        for j,(l,rr) in enumerate(zip(xs,xs[1:])):
            if l<=center<=rr and (r-x)<=1.5*(rr-l):
                parts[j].append((y,x,t));break
    raw_joined=[''.join(t for y,x,t in sorted(p)) for p in parts]
    parsed=[header_label(s) for s in raw_joined]
    # Contextual resolution of bare leaf "金额" (or truncated "金"): never map interior
    # salary sub-headers ("岗位工资->金额" / "薪级->金额") to 补发金额.
    for j,raw in enumerate(raw_joined):
        if not parsed[j] and re.fullmatch(r'金额|金',raw):
            if j>0 and parsed[j-1]=='薪级':
                parsed[j]='薪级工资'
            elif j>0 and parsed[j-1]=='岗位等级':
                parsed[j]='岗位工资'
            elif j>0 and parsed[j-1]=='岗位工资':
                parsed[j-1]='岗位等级'
                parsed[j]='岗位工资'
            elif raw=='金额' and ((j>0 and parsed[j-1] in ('补发月数','月增资额','起薪年月')) or j>=n-2):
                parsed[j]='补发金额'
    # Two adjacent identical "薪级" columns (truncated "薪级工资" -> "薪级"): second is 薪级工资.
    for j in range(n-1):
        if parsed[j]=='薪级' and parsed[j+1]=='薪级':
            parsed[j+1]='薪级工资'
    recognized=sum(bool(x) for x in parsed)
    out=[p or f'列{i+1}' for i,p in enumerate(parsed)]
    if parsed.count('姓名')>1:return out,False
    has_name=parsed.count('姓名')==1
    salary={'小计','岗位等级','岗位工资','薪级','薪级工资','见习工资','义教津贴','义教津贴1','义教津贴2','义教补贴','岗位津贴','生活补贴'}
    repeated=['岗位工资','薪级工资','薪级','岗位等级','小计']
    # All possible divisions must be consistent with repeated leaves and parent centers.
    # Identifying a unique semantic mapping is stronger than choosing a physical split.
    salary_ids=[i for i,v in enumerate(parsed) if v in salary]
    mappings=set()
    if salary_ids:
        start=min(salary_ids)
        # Single ungrouped post/grade columns (and intervening identity cols such as 上年考核)
        # before the salary blocks are shared by both sides.
        while start<len(parsed) and (parsed[start] not in salary or (parsed[start] in ('岗位等级','薪级') and parsed.count(parsed[start])==1)):
            start+=1
        end=max(salary_ids)+1
        subtotal_ids=[i for i in range(start,end) if parsed[i]=='小计']
        rep_pairs=[[i for i,v in enumerate(parsed) if v==role] for role in repeated]
        strides={ids[1]-ids[0] for ids in rep_pairs if len(ids)==2}
        unique_stride=next(iter(strides)) if len(strides)==1 else 0
        required_single_cut=-1
        if len(subtotal_ids)==1 and unique_stride>=3:
            s=subtotal_ids[0]
            min_first=min((ids[0] for ids in rep_pairs if len(ids)==2),default=end)
            max_first=max((ids[0] for ids in rep_pairs if len(ids)==2),default=-1)
            min_second=min((ids[1] for ids in rep_pairs if len(ids)==2),default=end)
            if s<min_first and s+unique_stride<=min_second and s+unique_stride<len(parsed) and parsed[s+unique_stride]=='':
                required_single_cut=s+unique_stride
            elif max_first<s<=min_second and s-unique_stride>=0 and parsed[s-unique_stride]=='':
                required_single_cut=s
        for cut in range(start+1,end):
            # When both salary blocks begin with 小计, the split must fall on the second 小计.
            if len(subtotal_ids)==2 and subtotal_ids[0]==start and cut!=subtotal_ids[1]:continue
            if required_single_cut>=0 and cut!=required_single_cut:continue
            if any(len([i for i,v in enumerate(parsed) if v==role])>2 for role in repeated):continue
            if any(len(ids)==2 and not(ids[0]<cut<=ids[1]) for role in repeated for ids in [[i for i,v in enumerate(parsed) if v==role]]):continue
            if any(side=='变动前' and cx>=xs[cut] or side=='变动后' and cx<xs[cut] for cx,side in parents):continue
            adj_parsed=list(parsed)
            # 2021 standard-adjustment forms print two adjacent identical "义教津贴" columns on each side.
            # Support both symmetric (2+2) and asymmetric (2+1/0) cases when one side lost a heading.
            left_yj=[i for i in range(start,cut) if adj_parsed[i]=='义教津贴']
            right_yj=[i for i in range(cut,end) if adj_parsed[i]=='义教津贴']
            if len(left_yj)==2 and left_yj[1]==left_yj[0]+1:
                if len(right_yj)==2 and right_yj[1]==right_yj[0]+1:
                    adj_parsed[left_yj[0]],adj_parsed[left_yj[1]]='义教津贴1','义教津贴2'
                    adj_parsed[right_yj[0]],adj_parsed[right_yj[1]]='义教津贴1','义教津贴2'
                elif len(right_yj)==1:
                    off=right_yj[0]-cut
                    if off==left_yj[0]-start:
                        adj_parsed[left_yj[0]],adj_parsed[left_yj[1]]='义教津贴1','义教津贴2'
                        adj_parsed[right_yj[0]]='义教津贴1'
                    elif off==left_yj[1]-start:
                        adj_parsed[left_yj[0]],adj_parsed[left_yj[1]]='义教津贴1','义教津贴2'
                        adj_parsed[right_yj[0]]='义教津贴2'
                elif len(right_yj)==0:
                    adj_parsed[left_yj[0]],adj_parsed[left_yj[1]]='义教津贴1','义教津贴2'
            elif len(right_yj)==2 and right_yj[1]==right_yj[0]+1:
                if len(left_yj)==1:
                    off=left_yj[0]-start
                    if off==right_yj[0]-cut:
                        adj_parsed[right_yj[0]],adj_parsed[right_yj[1]]='义教津贴1','义教津贴2'
                        adj_parsed[left_yj[0]]='义教津贴1'
                    elif off==right_yj[1]-cut:
                        adj_parsed[right_yj[0]],adj_parsed[right_yj[1]]='义教津贴1','义教津贴2'
                        adj_parsed[left_yj[0]]='义教津贴2'
                elif len(left_yj)==0:
                    adj_parsed[right_yj[0]],adj_parsed[right_yj[1]]='义教津贴1','义教津贴2'
            left=[v for v in adj_parsed[start:cut] if v in salary];right=[v for v in adj_parsed[cut:end] if v in salary]
            if not any(v in left for v in ('岗位工资','薪级工资','见习工资')) or not any(v in right for v in ('岗位工资','薪级工资','见习工资')):continue
            if len(left)!=len(set(left)) or len(right)!=len(set(right)):continue
            candidate=tuple(('变动前' if i<cut else '变动后')+v if start<=i<end and v in salary else out[i] for i,v in enumerate(adj_parsed))
            mappings.add(candidate)
    if len(mappings)==1:
        out=list(next(iter(mappings)))
        return out,has_name and recognized==n
    # One-sided new-hire roster is accepted only by actual printed parent evidence.
    if parents and all(side=='变动后' for _,side in parents) and all(parsed.count(v)<=1 for v in repeated) and any(v in parsed for v in ('岗位工资','见习工资')):
        return ['变动后'+v if v in salary else out[i] for i,v in enumerate(parsed)],has_name and recognized==n
    return out,False


def is_non_data_row(row, idx=0, total_rows=0):
    """Identify blank, pre-printed blank numbered, column-index banner, header or summary rows."""
    cells=[norm(c) for c in row]
    if not cells:return True
    def _blank_or_noise(v):
        return (not v) or bool(re.fullmatch(r'[-—–_－=~·•.,!！|]+',v))
    if all(_blank_or_noise(v) for v in cells):
        return True
    # Pre-printed blank numbered row (serial in col 0, rest empty/dash/single noise char,
    # allowing at most one stray 1-char OCR sliver such as '1' when no name/date/amount exists).
    if re.fullmatch(r'\d{1,4}',cells[0]):
        rest_substantive=[v for v in cells[1:] if not (_blank_or_noise(v) or (len(v)==1 and not re.match(r'[\u4e00-\u9fff0-9]',v)))]
        if not rest_substantive or (len(rest_substantive)==1 and len(rest_substantive[0])==1 and not re.match(r'[\u4e00-\u9fff]',rest_substantive[0])):
            return True
    # Printed column-number banner row: ['1','2','3',...,'24'].
    if len(cells)>=8 and sum(cells[j]==str(j+1) for j in range(len(cells)))>=max(6,len(cells)//2):
        return True
    head4=''.join(cells[:4])
    if re.search(r'(?:本页|页)?(?:小计|合计|总计|累计)',head4):
        return True
    if '姓名' in cells[:4] and any(re.search(r'岗位工资|薪级工资|人员编号',v) for v in cells):
        return True
    has_identity_marker=any(
        re.fullmatch(r'[男女]',v) or bool(YM.fullmatch(v)) or
        bool(re.search(r'专技|专业技术|管理|工勤|技术工|普通工|见习|试用|本科|大专|硕士|博士|中专|高中|\d{1,2}级',v))
        for v in cells
    )
    # Truncated "合计" -> "计" in col 1..2 with no identity markers anywhere in the row.
    if not has_identity_marker and any(v=='计' for v in cells[:3]):
        return True
    # Trailing structural summary row (e.g. garbled "本页小计" in the last 1-2 rows).
    if total_rows>=3 and idx>=total_rows-2 and not has_identity_marker:
        large_nums=sum(bool(re.fullmatch(r'\d{4,7}(?:\.\d{1,2})?',v.replace(',',''))) for v in cells[4:])
        if large_nums>=2 and not re.fullmatch(r'\d{1,4}',cells[0]):
            return True
    return False


def fill_header_gaps(fields,rows,change_type='',backpay_end_ym=''):
    fields=list(fields)
    data_rows=[r for idx,r in enumerate(rows) if len(r)==len(fields) and not is_non_data_row(r,idx,len(rows))]
    if not data_rows:
        return fields,all(not re.fullmatch(r'列\d+',f) for f in fields)
    edu_re=r'(?:大学)?本科(?:学士|学位)?|(?:大学)?专科|大专|中专|中师|高中|职高|技校|硕士(?:研究生|学位)?|博士(?:研究生|学位)?|学士学位|研究生|初中|小学'
    non_name_re=r'姓名|性别|序号|人员|编号|工号|工作|学历|本科|大专|中专|高中|硕士|博士|专技|管理|工勤|合计|小计|总计|工资|薪级|岗位|津贴|补贴|合格|优秀'
    amt_roles=('岗位工资','薪级工资','见习工资','试用工资','义教津贴','义教津贴1','义教津贴2','义教补贴','岗位津贴','生活补贴')
    # On verified-split single-person rosters (共1页第1页 / 1-row tail page) with >= 65% printed headings
    # already recognized, allow 1-row evidence under the exact same strict format/anchor/subtotal checks.
    initial_known=sum(not re.fullmatch(r'列\d+',f) for f in fields)
    single_row_ok=(
        len(data_rows)==1
        and initial_known>=max(8,int(len(fields)*0.65))
        and '变动前小计' in fields and '变动后小计' in fields
    )
    min_req=1 if single_row_ok else 2
    def num_val_s(s):
        s=norm(s).replace(',','')
        if s in ('-','--','—'):return 0.0
        return float(s) if re.fullmatch(r'-?\d+(?:\.\d{1,2})?',s) else None
    def norm_ym(s):
        m=re.fullmatch(r'((?:19|20)\d{2})[.\-/年](\d{1,2})月?',norm(s))
        return f'{int(m[1]):04d}-{int(m[2]):02d}' if m and 1<=int(m[2])<=12 else ''
    for _ in range(len(fields)):
        changed=False
        for i,field in enumerate(fields):
            if not re.fullmatch(r'列\d+',field):continue
            values=[norm(r[i]) for r in data_rows if len(r)>i and norm(r[i]) and norm(r[i]) not in ('-','--','—')]
            prev=fields[i-1] if i>0 else ''
            nxt=fields[i+1] if i+1<len(fields) else ''
            nxt2=fields[i+2] if i+2<len(fields) else ''
            # Sparse/blank/1-glitch 应计学龄 strictly sandwiched between 工作年限 and 最高学历.
            if prev=='工作年限' and nxt=='最高学历' and '应计学龄' not in fields and len(data_rows)>=min_req:
                if (not values) or (sum(bool(re.fullmatch(r'\d{1,2}年?|^年$',v)) for v in values)/len(values)>=.75):
                    fields[i]='应计学龄'
                    changed=True
                    continue
            if len(values)<min_req:continue
            def mostly(pattern):return sum(bool(re.fullmatch(pattern,v)) for v in values)/len(values)>=.85
            assigned=''
            if i==0 and (nxt=='人员编号' or (re.fullmatch(r'列\d+',nxt) and nxt2=='姓名')) and mostly(r'\d{1,4}'):
                nums=[int(v) for v in values if v.isdigit()]
                if (len(nums)>=2 and all(0<b-a<=2 for a,b in zip(nums,nums[1:]))) or (min_req==1 and len(nums)==1 and 1<=nums[0]<=999):assigned='序号'
            elif i<=1 and nxt=='姓名' and '人员编号' not in fields and mostly(r'[A-Za-z]?\d{3,10}'):
                assigned='人员编号'
            elif i<=3 and '姓名' not in fields and (
                (prev=='人员编号' and (nxt in ('性别','工作时间') or (re.fullmatch(r'列\d+',nxt) and nxt2 in ('工作时间','工作年限','列5'))))
                or (re.fullmatch(r'列\d+',prev) and nxt in ('性别','工作时间'))
            ) and mostly(r'[\u3400-\u9fff·]{2,4}') and not any(re.search(non_name_re,v) for v in values):
                assigned='姓名'
            elif prev=='姓名' and '性别' not in fields and mostly(r'[男女]'):
                assigned='性别'
            elif prev in ('姓名','性别') and '工作时间' not in fields and mostly(r'(?:19|20)\d{2}[.\-/年]\d{1,2}月?'):
                assigned='工作时间'
            elif '最高学历' not in fields and (prev in ('工作年限','应计学龄','工作时间','性别') or nxt in ('岗位','岗位等级','教护龄','提高10%','工作年限','应计学龄') or nxt.startswith('变动前')) and mostly(edu_re):
                assigned='最高学历'
            elif prev in ('工作时间','最高学历') and '工作年限' not in fields and (nxt in ('应计学龄','最高学历') or (re.fullmatch(r'列\d+',nxt) and nxt2 in ('最高学历','岗位','岗位等级','工作间断'))) and mostly(r'\d{1,2}年?'):
                if change_type=='probation_regular' and nxt=='最高学历' and '应计学龄' not in fields:
                    assigned='应计学龄'
                else:
                    assigned='工作年限'
            elif prev=='工作年限' and '应计学龄' not in fields and (nxt in ('最高学历','岗位','岗位等级','教护龄','工作间断') or nxt.startswith('变动前')) and mostly(r'\d{1,2}年?'):
                assigned='应计学龄'
            if assigned:
                fields[i]=assigned
                changed=True
        # Repair parent-shifted "岗位工资" + missing "金额" pair (2019 forms where parent 岗位工资
        # landed on the rank column while leaf 金额 was missed as 列N).
        for side_prefix in ('变动前', '变动后'):
            pw=side_prefix+'岗位工资'
            pr=side_prefix+'岗位等级'
            if pw in fields and pr not in fields:
                pi=fields.index(pw)
                if pi+1<len(fields) and re.fullmatch(r'列\d+',fields[pi+1]):
                    rvals=[norm(r[pi]) for r in data_rows if norm(r[pi]) and norm(r[pi]) not in ('-','--','—')]
                    avals=[norm(r[pi+1]) for r in data_rows if norm(r[pi+1]) and norm(r[pi+1]) not in ('-','--','—')]
                    if len(rvals)>=min_req and len(avals)>=min_req:
                        rank_ok=sum(bool(re.search(r'专技|专业技术|管理|工勤|技术工|普通工|职员|见习|试用',v)) for v in rvals)/len(rvals)>=.85
                        amt_ok=sum(bool(re.fullmatch(r'\d{3,5}(?:\.\d{1,2})?',v.replace(',',''))) for v in avals)/len(avals)>=.85
                        if rank_ok and amt_ok:
                            fields[pi]=pr
                            fields[pi+1]=pw
                            changed=True
        # Recover missing symmetric 变动前小计 or 变动后小计 when only one side has 小计,
        # verified by unique repeated-role stride AND exact row-level subtotal arithmetic.
        pre_sub=fields.index('变动前小计') if '变动前小计' in fields else -1
        post_sub=fields.index('变动后小计') if '变动后小计' in fields else -1
        if (pre_sub>=0) != (post_sub>=0):
            pair_strides=[]
            for role in ('岗位等级','岗位工资','薪级','薪级工资','见习工资','义教津贴','义教津贴1','义教津贴2','义教补贴'):
                if ('变动前'+role) in fields and ('变动后'+role) in fields:
                    pair_strides.append(fields.index('变动后'+role)-fields.index('变动前'+role))
            if len(pair_strides)>=2 and len(set(pair_strides))==1 and pair_strides[0]>=3:
                stride=pair_strides[0]
                if pre_sub>=0 and post_sub<0:
                    cand=pre_sub+stride
                    target_side,other_side,mirror_delta='变动后','变动前',-stride
                else:
                    cand=post_sub-stride
                    target_side,other_side,mirror_delta='变动前','变动后',stride
                if 0<=cand<len(fields) and re.fullmatch(r'列\d+',fields[cand]):
                    side_end=min(len(fields),cand+stride)
                    side_amt_cols=[]
                    for j in range(cand+1,side_end):
                        f=fields[j]
                        if f.startswith(target_side) and f[3:] in amt_roles:
                            side_amt_cols.append(j)
                        elif re.fullmatch(r'列\d+',f):
                            mj=j+mirror_delta
                            mf=fields[mj] if 0<=mj<len(fields) else ''
                            if mf.startswith(other_side) and mf[3:] in amt_roles:
                                side_amt_cols.append(j)
                    if len(side_amt_cols)>=2:
                        di=fields.index('月增资额') if '月增资额' in fields else -1
                        ok_cnt=tot_cnt=double_eq_cnt=0
                        for r in data_rows:
                            sub=num_val_s(r[cand])
                            vals_c=[num_val_s(r[j]) for j in side_amt_cols]
                            if sub is None or any(v is None for v in vals_c):continue
                            tot_cnt+=1
                            if round((sum(vals_c)-sub)*100)==0:
                                ok_cnt+=1
                                if di>=0:
                                    other_s=num_val_s(r[pre_sub if target_side=='变动后' else post_sub])
                                    dv=num_val_s(r[di])
                                    if other_s is not None and dv is not None:
                                        diff=(sub-other_s) if target_side=='变动后' else (other_s-sub)
                                        if round((diff-dv)*100)==0:double_eq_cnt+=1
                        if (tot_cnt>=2 and ok_cnt/tot_cnt>=.85) or (len(data_rows)<=2 and tot_cnt==1 and ok_cnt==1 and double_eq_cnt==1):
                            fields[cand]=target_side+'小计'
                            changed=True
                            pre_sub=fields.index('变动前小计') if '变动前小计' in fields else -1
                            post_sub=fields.index('变动后小计') if '变动后小计' in fields else -1
        # Symmetric missing salary-component recovery verified by subtotal arithmetic:
        # When 变动前 and 变动后 both have 小计 with stride block_len = post_sub - pre_sub:
        # 1) Bidirectional rank columns (薪级 / 岗位等级)
        # 2) Anchor + subtotal sum for single missing 薪级工资/岗位工资 (breaks simultaneous-unknown deadlock)
        # 3) Bidirectional symmetric amount columns (变动前 <-> 变动后), including 见习/试用 empty 变动前薪级工资.
        if pre_sub>=0 and post_sub>pre_sub:
            block_len=post_sub-pre_sub
            # 1) Bidirectional non-amount rank columns (薪级 / 岗位等级).
            for side_prefix, other_prefix, base_idx, mirror_delta in (
                ('变动后', '变动前', post_sub, -block_len),
                ('变动前', '变动后', pre_sub, block_len),
            ):
                side_end=min(len(fields),base_idx+block_len)
                for ui in range(base_idx+1,side_end):
                    if not re.fullmatch(r'列\d+',fields[ui]):continue
                    mi=ui+mirror_delta
                    mf=fields[mi] if 0<=mi<len(fields) else ''
                    role=mf[3:] if mf.startswith(other_prefix) else ''
                    if role not in ('薪级','岗位等级') or (side_prefix+role) in fields:continue
                    uvals=[norm(r[ui]) for r in data_rows if len(r)>ui and norm(r[ui]) and norm(r[ui]) not in ('-','--','—')]
                    if len(uvals)<2:continue
                    pat=r'\d{1,2}级' if role=='薪级' else r'.*(?:专技|专业技术|管理|工勤|技术工|普通工|职员|见习|试用).*'
                    if sum(bool(re.fullmatch(pat,v)) for v in uvals)/len(uvals)>=.85:
                        fields[ui]=side_prefix+role
                        changed=True
            # 2) Anchor + subtotal sum when one side has a single unknown column right after 薪级/岗位等级/义教津贴.
            for side_prefix, base_idx, mirror_delta in (
                ('变动后', post_sub, -block_len),
                ('变动前', pre_sub, block_len),
            ):
                side_end=min(len(fields),base_idx+block_len)
                side_unk=[i for i in range(base_idx+1,side_end) if re.fullmatch(r'列\d+',fields[i])]
                if len(side_unk)==1:
                    ui=side_unk[0]
                    left_f=fields[ui-1] if ui>base_idx else ''
                    cand_role=(
                        '薪级工资' if left_f==side_prefix+'薪级'
                        else '岗位工资' if left_f==side_prefix+'岗位等级'
                        else '义教补贴' if (left_f==side_prefix+'义教津贴' and ui==side_end-1)
                        else ''
                    )
                    if cand_role and (side_prefix+cand_role) not in fields:
                        known_cols=[j for j in range(base_idx+1,side_end) if fields[j].startswith(side_prefix) and fields[j][3:] in amt_roles]
                        ok_cnt=tot_cnt=nonzero_cnt=0
                        for r in data_rows:
                            sub=num_val_s(r[base_idx])
                            ks=[num_val_s(r[j]) for j in known_cols]
                            u=num_val_s(r[ui])
                            if sub is None or any(v is None for v in ks) or u is None:continue
                            tot_cnt+=1
                            if round((sum(ks)+u-sub)*100)==0:
                                if cand_role=='义教补贴':
                                    mi=ui+mirror_delta
                                    mv=num_val_s(r[mi]) if 0<=mi<len(r) else None
                                    if mv is not None and round((mv-u)*100)==0:
                                        ok_cnt+=1
                                        if u>0:nonzero_cnt+=1
                                else:
                                    ok_cnt+=1
                                    if u>0:nonzero_cnt+=1
                        if tot_cnt>=min_req and nonzero_cnt>=1 and ok_cnt/tot_cnt>=.85:
                            fields[ui]=side_prefix+cand_role
                            changed=True
            # 3) Bidirectional symmetric amount recovery (变动后 <- 变动前 and 变动前 <- 变动后).
            for side_prefix, other_prefix, base_idx, mirror_delta in (
                ('变动后', '变动前', post_sub, -block_len),
                ('变动前', '变动后', pre_sub, block_len),
            ):
                side_end=min(len(fields),base_idx+block_len)
                side_unk=[i for i in range(base_idx+1,side_end) if re.fullmatch(r'列\d+',fields[i])]
                if not (1<=len(side_unk)<=2):continue
                mirror_roles=[]
                for ui in side_unk:
                    mi=ui+mirror_delta
                    mf=fields[mi] if 0<=mi<len(fields) else ''
                    role=mf[3:] if mf.startswith(other_prefix) else ''
                    mirror_roles.append(role if role in amt_roles and (side_prefix+role) not in fields else '')
                if not all(mirror_roles):continue
                known_cols=[j for j in range(base_idx+1,side_end) if fields[j].startswith(side_prefix) and fields[j][3:] in amt_roles]
                post_rank_idx=fields.index(side_prefix+'岗位等级') if (side_prefix+'岗位等级') in fields else -1
                grade_idx=fields.index(side_prefix+'薪级') if (side_prefix+'薪级') in fields else -1
                ok_cnt=tot_cnt=0
                for r in data_rows:
                    sub=num_val_s(r[base_idx])
                    ks=[num_val_s(r[j]) for j in known_cols]
                    if sub is None or any(v is None for v in ks):continue
                    us=[]
                    row_bad=False
                    for ui,role in zip(side_unk,mirror_roles):
                        u=num_val_s(r[ui])
                        if u is None and role=='薪级工资':
                            raw_u=norm(r[ui])
                            is_prob=(post_rank_idx>=0 and bool(re.search(r'见习|试用',norm(r[post_rank_idx])))) or (
                                grade_idx>=0 and (not norm(r[grade_idx]) or norm(r[grade_idx]) in ('-','--','—'))
                            )
                            if is_prob and (not raw_u or bool(re.fullmatch(r'[^\w\u4e00-\u9fff]',raw_u))):
                                u=0.0
                        if u is None:
                            row_bad=True;break
                        us.append(u)
                    if row_bad:continue
                    tot_cnt+=1
                    if round((sum(ks)+sum(us)-sub)*100)==0:
                        if len(side_unk)==2:
                            pv0=num_val_s(r[side_unk[0]+mirror_delta])
                            pv1=num_val_s(r[side_unk[1]+mirror_delta])
                            anchored_first=(
                                (mirror_roles[0]=='薪级工资' and fields[side_unk[0]-1]==side_prefix+'薪级')
                                or (mirror_roles[0]=='岗位工资' and fields[side_unk[0]-1]==side_prefix+'岗位等级')
                            )
                            const_match=(pv1 is not None and round((pv1-us[1])*100)==0) or (pv0 is not None and round((pv0-us[0])*100)==0)
                            not_swapped=not (pv0 is not None and pv1 is not None and pv0!=pv1 and round((pv0-us[1])*100)==0 and round((pv1-us[0])*100)==0)
                            if const_match or (anchored_first and not_swapped):
                                ok_cnt+=1
                        else:
                            ok_cnt+=1
                if tot_cnt>=min_req and ok_cnt/tot_cnt>=.85:
                    for ui,role in zip(side_unk,mirror_roles):
                        fields[ui]=side_prefix+role
                    changed=True
        # Tail arithmetic/date gaps right after the verified 变动后 salary block:
        # 1) 月增资额: verified by 变动后小计 - 变动前小计 == row[i] on >= 85% of valid rows
        # 2) 起薪年月: YYYY.MM right after 月增资额
        # 3) 补发月数 / 补发金额: verified by 月增资额 * 补发月数 == 补发金额 on >= 85% of valid rows
        #    (or zero-backpay tail when 起薪年月 >= backpayEndYm and no Chinese remarks appear).
        sal_hi=max((idx for idx,f in enumerate(fields) if f.startswith('变动后')),default=-1)
        if sal_hi>=0 and sal_hi+1<len(fields):
            # Repair right-shifted 月增资额 header landing on the 起薪年月 date column.
            if (
                sal_hi+2<len(fields)
                and re.fullmatch(r'列\d+',fields[sal_hi+1])
                and fields[sal_hi+2]=='月增资额'
                and '起薪年月' not in fields
                and pre_sub>=0 and post_sub>=0
            ):
                date_vals=[norm(r[sal_hi+2]) for r in data_rows if norm(r[sal_hi+2]) and norm(r[sal_hi+2]) not in ('-','--','—')]
                if len(date_vals)>=min_req and sum(bool(re.fullmatch(r'(?:19|20)\d{2}[.\-/年]\d{1,2}月?',v)) for v in date_vals)/len(date_vals)>=.85:
                    ok_cnt=tot_cnt=0
                    for r in data_rows:
                        a,b,d=num_val_s(r[pre_sub]),num_val_s(r[post_sub]),num_val_s(r[sal_hi+1])
                        if a is None or b is None or d is None:continue
                        tot_cnt+=1
                        if round((b-a-d)*100)==0:ok_cnt+=1
                    if tot_cnt>=min_req and ok_cnt/tot_cnt>=.85:
                        fields[sal_hi+1]='月增资额'
                        fields[sal_hi+2]='起薪年月'
                        changed=True
            for i in range(sal_hi+1,len(fields)):
                if not re.fullmatch(r'列\d+',fields[i]):continue
                prev=fields[i-1] if i>0 else ''
                nxt=fields[i+1] if i+1<len(fields) else ''
                vals=[norm(r[i]) for r in data_rows if len(r)>i and norm(r[i]) and norm(r[i]) not in ('-','--','—')]
                assigned=''
                if i==sal_hi+1 and '月增资额' not in fields and pre_sub>=0 and post_sub>=0:
                    ok_cnt=tot_cnt=prefix_ok=0
                    for r in data_rows:
                        if len(r)<=max(pre_sub,post_sub,i):continue
                        a,b,d=num_val_s(r[pre_sub]),num_val_s(r[post_sub]),num_val_s(r[i])
                        if a is None or b is None or d is None:continue
                        tot_cnt+=1
                        if round((b-a-d)*100)==0:
                            ok_cnt+=1
                        elif nxt=='起薪年月':
                            true_s=str(int(round(b-a)))
                            raw_d=norm(r[i])
                            if len(raw_d)>=2 and true_s.startswith(raw_d):
                                prefix_ok+=1
                    if tot_cnt>=min_req and (ok_cnt/tot_cnt>=.85 or (nxt=='起薪年月' and ok_cnt>=1 and (ok_cnt+prefix_ok)/tot_cnt>=.85)):
                        assigned='月增资额'
                elif prev=='月增资额' and '起薪年月' not in fields and len(vals)>=min_req and sum(bool(re.fullmatch(r'(?:19|20)\d{2}[.\-/年]\d{1,2}月?',v)) for v in vals)/len(vals)>=.85:
                    assigned='起薪年月'
                elif prev in ('月增资额','起薪年月') and i+1<len(fields) and re.fullmatch(r'列\d+',fields[i+1]) and '补发月数' not in fields and '补发金额' not in fields and '月增资额' in fields:
                    di=fields.index('月增资额'); bi=i+1
                    ok_cnt=tot_cnt=nonzero_cnt=0
                    for r in data_rows:
                        if len(r)<=max(di,i,bi):continue
                        d,m,b=num_val_s(r[di]),num_val_s(r[i]),num_val_s(r[bi])
                        if d is None or m is None or b is None or not float(m).is_integer() or not (0<=m<=120):continue
                        tot_cnt+=1
                        if round((d*m-b)*100)==0:
                            ok_cnt+=1
                            if d!=0 and m>0:nonzero_cnt+=1
                    if tot_cnt>=min_req and nonzero_cnt>=1 and ok_cnt/tot_cnt>=.85:
                        fields[i]='补发月数'
                        fields[i+1]='补发金额'
                        changed=True
                        continue
                    # Zero-backpay final pair directly after 起薪年月 backed by 起薪年月 >= backpayEndYm.
                    if prev=='起薪年月' and i==len(fields)-2 and backpay_end_ym and len(data_rows)>=2:
                        ym_col=i-1
                        ym_ge=sum(bool(norm_ym(r[ym_col])) and norm_ym(r[ym_col])>=backpay_end_ym for r in data_rows)
                        has_remark=any(bool(re.search(r'[\u4e00-\u9fff]{2,}',norm(r[j]))) for r in data_rows for j in (i,bi))
                        has_big_num=any(
                            (num_val_s(r[j]) is not None and abs(num_val_s(r[j]))>=2)
                            for r in data_rows for j in (i,bi)
                        )
                        if ym_ge/len(data_rows)>=.85 and not has_remark and not has_big_num:
                            fields[i]='补发月数'
                            fields[i+1]='补发金额'
                            changed=True
                            continue
                elif prev in ('月增资额','起薪年月') and nxt=='补发金额' and '补发月数' not in fields and '月增资额' in fields:
                    di=fields.index('月增资额'); bi=i+1
                    ok_cnt=tot_cnt=0
                    for r in data_rows:
                        if len(r)<=max(di,i,bi):continue
                        d,m,b=num_val_s(r[di]),num_val_s(r[i]),num_val_s(r[bi])
                        if d is None or m is None or b is None or not float(m).is_integer() or not (0<=m<=120):continue
                        tot_cnt+=1
                        if round((d*m-b)*100)==0:ok_cnt+=1
                    if tot_cnt>=min_req and ok_cnt/tot_cnt>=.85:
                        assigned='补发月数'
                    elif prev=='起薪年月' and backpay_end_ym and len(data_rows)>=2:
                        ym_col=i-1
                        ym_ge=sum(bool(norm_ym(r[ym_col])) and norm_ym(r[ym_col])>=backpay_end_ym for r in data_rows)
                        has_remark=any(bool(re.search(r'[\u4e00-\u9fff]{2,}',norm(r[j]))) for r in data_rows for j in (i,bi))
                        has_big_num=any(
                            (num_val_s(r[j]) is not None and abs(num_val_s(r[j]))>=2)
                            for r in data_rows for j in (i,bi)
                        )
                        if ym_ge/len(data_rows)>=.85 and not has_remark and not has_big_num:
                            assigned='补发月数'
                elif prev=='补发月数' and '补发金额' not in fields and '月增资额' in fields:
                    di=fields.index('月增资额'); mi=i-1
                    ok_cnt=tot_cnt=zero_m_cnt=0
                    for r in data_rows:
                        if len(r)<=max(di,mi,i):continue
                        d,m=num_val_s(r[di]),num_val_s(r[mi])
                        raw_b=norm(r[i])
                        if m==0:zero_m_cnt+=1
                        b=0.0 if (m==0 and (not raw_b or bool(re.fullmatch(r'[^\w\u4e00-\u9fff]',raw_b)))) else num_val_s(r[i])
                        if d is None or m is None or b is None or not float(m).is_integer() or not (0<=m<=120):continue
                        tot_cnt+=1
                        if round((d*m-b)*100)==0:ok_cnt+=1
                    if tot_cnt>=min_req and ok_cnt/tot_cnt>=.85:
                        assigned='补发金额'
                    elif i==len(fields)-1 and len(data_rows)>=2 and (
                        zero_m_cnt/len(data_rows)>=.85
                        or (
                            backpay_end_ym
                            and '起薪年月' in fields
                            and sum(bool(norm_ym(r[fields.index('起薪年月')])) and norm_ym(r[fields.index('起薪年月')])>=backpay_end_ym for r in data_rows)/len(data_rows)>=.85
                        )
                    ):
                        has_remark=any(bool(re.search(r'[\u4e00-\u9fff]{2,}',norm(r[i]))) for r in data_rows)
                        has_big_num=any(num_val_s(r[i]) is not None and abs(num_val_s(r[i]))>=2 for r in data_rows)
                        if not has_remark and not has_big_num:
                            assigned='补发金额'
                if assigned:
                    fields[i]=assigned
                    changed=True
        if not changed:
            break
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
        if not cut.size:return 1
        bg=float(np.percentile(cut,85))
        thr=min(155,max(55,round(bg-45)))
        return float((cut<thr).mean(axis=1).max())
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

def _slanted_strike(mask, extended, min_span, maxgap):
    # A slight residual tilt can split one long stroke into short horizontal runs.
    # Search only angles that can span the middle strip, at ~1 px per min_span.
    tilt = min(np.pi / 36, np.arctan(len(mask) / min_span))
    peaks = cv.HoughLines(mask.astype(np.uint8), 1, 1 / min_span, max(20, min_span // 3),
                          min_theta=np.pi / 2 - tilt, max_theta=np.pi / 2 + tilt)
    if peaks is None:
        return None
    xs = np.arange(mask.shape[1])
    for rho, theta in peaks.reshape(-1, 2)[:8]:
        ys = np.rint((rho - xs * np.cos(theta)) / np.sin(theta)).astype(int)
        valid = (ys >= 0) & (ys < len(mask))
        line = np.zeros_like(valid)
        line[valid] = extended[ys[valid], xs[valid]]
        ids = np.flatnonzero(line)
        for group in np.split(ids, np.flatnonzero(np.diff(ids) > 2 * maxgap + 1) + 1):
            if len(group) < .90 * min_span:
                continue
            x0, x1 = int(group[0]), int(group[-1])
            span = x1 - x0 + 1
            if span >= min_span and len(group) >= .90 * span and abs(ys[x1] - ys[x0]) >= 3:
                return x0, x1, ys[x0:x1+1], line
    return None

def detect_strike(im,xs,bands,warnings):
    # Identical normalized geometry to OCR, no EXIF disagreement or skew mismatch.
    gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY);h,w=gray.shape
    if len(xs)<2:return []
    l=max(0,min(w-1,int(xs[0])));r=max(l+1,min(w-1,int(xs[-1])));span=r-l
    step=2 if span>1200 else 1;maxgap=2 if step==2 else 3;total=span//step+1;out=[]
    col_bounds=[]
    for c_l,c_r in zip(xs,xs[1:]):
        cl=max(l,min(r,int(c_l)));cr=max(cl,min(r,int(c_r)))
        if cr-cl>=8:
            pad=max(2,min(6,(cr-cl)//8))
            col_bounds.append(((cl+pad-l)//step,(cr-pad-l)//step))
    for i,(a,b) in enumerate(bands):
        if i<len(warnings) and re.search('划掉|作废|删除线',warnings[i] or ''):out.append(i);continue
        a=max(0,min(h-1,int(a)));b=max(a+1,min(h-1,int(b)));rh=b-a
        if rh<6 or span<40:continue
        top=a+max(2,int(rh*.28));bottom=a+min(rh-2,int(np.ceil(rh*.72)))
        if bottom<=top:continue
        strip=gray[top:bottom+1,l:r+1:step]
        samples=strip[::max(1,(bottom-top)//4),::max(1,strip.shape[1]//40)].ravel()
        bg=int(np.sort(samples)[int(len(samples)*.8)]) if len(samples) else 240
        threshold=min(165,max(85,round(bg-52)))
        mask=strip<=threshold
        extended=mask.copy()
        if mask.shape[0]>=2:
            extended[1:]|=mask[:-1];extended[:-1]|=mask[1:]
        if mask.shape[0]>=3:
            extended[2:]|=mask[:-2];extended[:-2]|=mask[2:]
        best=0;best_y=-1;best_seg=(0,0)
        for ry,line in enumerate(extended):
            ids=np.flatnonzero(line)
            if len(ids):
                for g in np.split(ids,np.flatnonzero(np.diff(ids)>maxgap+1)+1):
                    if len(g):
                        run=int(g[-1]-g[0]+1)
                        if run>best:
                            best=run;best_y=ry;best_seg=(int(g[0]),int(g[-1]))
        min_ratio=.45 if len(col_bounds)>=6 else .42
        if best_y<0:continue
        if best/total<min_ratio:
            if len(col_bounds)<6 or best/total<.25:continue
            tilted=_slanted_strike(mask,extended,int(np.ceil(total*min_ratio)),maxgap)
            if tilted is None:continue
            sx0,sx1,ys,line=tilted
            stroke=strip[np.clip(ys+np.arange(-2,3)[:,None],0,len(strip)-1),np.arange(sx0,sx1+1)]
        else:
            sx0,sx1=best_seg
            line=extended[best_y]
            stroke=strip[max(0,best_y-2):best_y+3,sx0:sx1+1]
        seg_mask=mask[:,sx0:sx1+1]
        # Reject full-row dark shadows/creases where most vertical rows in the middle band are dark.
        if seg_mask.shape[0]>=4 and float((seg_mask.mean(1)>=.5).mean())>.68:continue
        # Reject low-contrast gray smudges/folds lacking ink-level contrast against local paper background.
        stroke_pixels=stroke[stroke<=threshold]
        local_bg=float(np.percentile(strip[:,sx0:sx1+1],85))
        if stroke_pixels.size==0 or local_bg-float(np.median(stroke_pixels))<40:continue
        # On multi-column rosters, a true strikethrough must traverse the interior of at least 3 columns.
        if len(col_bounds)>=6:
            crossed=0
            for c0,c1 in col_bounds:
                if c1<=sx0 or c0>=sx1 or c1<=c0:continue
                if float(line[c0:c1].mean())>=.60:crossed+=1
            if crossed<3:continue
        out.append(i)
    return out

def _try_fill_identity_gaps(fields,rows,change_type,backpay_end_ym=''):
    if not rows:
        return fields,False
    salary_pos=[i for i,f in enumerate(fields) if f.startswith('变动前') or f.startswith('变动后')]
    if not salary_pos:
        return fields,False
    filled,all_filled=fill_header_gaps(fields,rows,change_type,backpay_end_ym=backpay_end_ym)
    return filled,all_filled and '姓名' in filled

def analyze_document(engine,im,xs,bands,rows,warnings,old_headings,allow_heavy_retry=True):
    h,w=im.shape[:2]
    first=min((a for a,b in bands),default=int(h*.25))
    pitch=max(10,int(np.median([b-a for a,b in bands]))) if bands else max(10,int(h*.035))
    # Keep a small vertical margin below `first` to protect slightly curved/tilted phone-photo leaf headings
    # while staying well above row-0 body text center (avoids wasting OCR on table body rows).
    safe_margin=max(12,int(pitch*.25))
    if bands and first>=int(h*.12):
        top=min(h,first+safe_margin)
    else:
        top=min(h,max(int(h*.29),first+pitch))
    # Preserve native DBNet min-side scaling on header strips so densely packed leaf headings
    # stay cleanly separated across all device resolutions (from 1080p phone/WeChat photos to 3700px scans).
    top_boxes=ocr_boxes(engine,im[:top],max_width=2200)
    end=max((b for a,b in bands),default=int(h*.78))
    foot=max(int(h*.64),min(int(h*.90),end+3))
    has_top_signal=(not bands) or any(
        ('花名册' in t or '审批表' in t or '单位' in t or '工资' in t or header_label(t))
        for *_,t,c in top_boxes if c>=.65
    )
    # Footer only scans for standalone approvalDate (no dense adjacent columns): try fast max=1600 first,
    # and fall back to native DBNet scaling if no approvalDate was detected.
    footer_boxes=ocr_boxes(engine,im[foot:],y0=foot,max_width=1600,det_limit_type='max',det_limit_side_len=1600) if has_top_signal else []
    doc=extract_document(top_boxes,footer_boxes,w,h)
    if has_top_signal and allow_heavy_retry and not doc.get('approvalDate') and im[foot:].size:
        retry_footer=ocr_boxes(engine,im[foot:],y0=foot,max_width=1800)
        if retry_footer:
            footer_boxes=retry_footer
            retry_doc_f=extract_document(top_boxes,footer_boxes,w,h)
            if retry_doc_f.get('approvalDate'):
                doc['approvalDate']=retry_doc_f['approvalDate']
    fields,verified=printed_headings(top_boxes,xs,first,old_headings) if bands else (old_headings,False)
    # Fast path: when title changeType and salary-block split are already resolved on pass 1,
    # fill unambiguous identity gaps before spending time on retry and per-cell crops.
    if bands and not verified and doc.get('changeType'):
        filled,all_filled=_try_fill_identity_gaps(fields,rows,doc.get('changeType',''),doc.get('backpayEndYm',''))
        if all_filled:
            fields,verified=filled,True
    # Targeted retry on the actual header with native DBNet scaling, confined to the pre-body region.
    if bands and not verified and first>30 and allow_heavy_retry:
        retry_boxes=ocr_boxes(engine,im[:first],max_width=4400)
        if not footer_boxes and any(
            ('花名册' in t or '审批表' in t or '单位' in t or '工资' in t or header_label(t))
            for *_,t,c in retry_boxes if c>=.65
        ):
            footer_boxes=ocr_boxes(engine,im[foot:],y0=foot,max_width=1800)
        if not doc.get('changeType') or not doc.get('approvalDate'):
            retry_doc=extract_document(retry_boxes,footer_boxes,w,h)
            for k,v in retry_doc.items():
                if k not in doc and v:doc[k]=v
        second,second_verified=printed_headings(retry_boxes,xs,first,old_headings)
        if second_verified:fields,verified=second,True
        elif sum(not re.fullmatch(r'列\d+',f) for f in second)>sum(not re.fullmatch(r'列\d+',f) for f in fields):
            fields=second
        if not verified and doc.get('changeType'):
            filled,all_filled=_try_fill_identity_gaps(fields,rows,doc.get('changeType',''),doc.get('backpayEndYm',''))
            if all_filled:
                fields,verified=filled,True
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
                scale=max(2.0,min(4.0,160.0/max(1,tile.shape[0])))
                enlarged=cv.resize(tile,None,fx=scale,fy=scale,interpolation=cv.INTER_CUBIC)
                observed=ocr_boxes(engine,enlarged,max_width=640,det_limit_type='max',det_limit_side_len=640)
                tokens=[(y,x,t,c) for x,y,rr,b,t,c in observed if c>=.82]
                if not tokens:continue
                label=header_label(''.join(t for y,x,t,c in sorted(tokens)))
                if label and all(not header_label(t) or header_label(t)==label for _,_,t,_ in tokens):
                    additional.append((l+pad,y0,r-pad,y1,label,min(c for _,_,_,c in tokens)))
            if additional:
                cropped,cropped_verified=printed_headings(retry_boxes+additional,xs,first,old_headings)
                if cropped_verified or sum(not re.fullmatch(r'列\d+',f) for f in cropped)>sum(not re.fullmatch(r'列\d+',f) for f in fields):
                    fields,verified=cropped,cropped_verified
    # Final identity-gap fill pass after any cropped leaf recoveries.
    if bands and not verified:
        filled,all_filled=_try_fill_identity_gaps(fields,rows,doc.get('changeType',''),doc.get('backpayEndYm',''))
        if sum(not re.fullmatch(r'列\d+',f) for f in filled)>sum(not re.fullmatch(r'列\d+',f) for f in fields):
            fields=filled
        if all_filled:
            verified=True
    # Verifying every printed heading is not enough: independently validate representative row types.
    if verified:
        name_index=fields.index('姓名') if '姓名' in fields else -1
        amount_indices=[i for i,f in enumerate(fields) if re.search(r'岗位工资|薪级工资|见习工资|小计|月增资',f)]
        data_rows=[r for idx,r in enumerate(rows) if len(r)==len(fields) and not is_non_data_row(r,idx,len(rows))]
        eval_rows=data_rows if data_rows else rows
        good=0
        for row in eval_rows:
            if len(row)!=len(fields) or name_index<0:continue
            name=norm(row[name_index])
            if not re.fullmatch(r'[\u3400-\u9fff·]{2,12}',name) or re.search(r'姓名|合计|小计|总计',name):continue
            amounts=sum(bool(re.fullmatch(r'\d{2,6}(?:\.\d{1,2})?',norm(row[i]))) for i in amount_indices)
            if amounts>=2:good+=1
        verified=bool(doc.get('changeType') and len(amount_indices)>=2 and good>=min(2,len(eval_rows)) and good*2>=max(1,len(eval_rows)-1))
    # Unknown printed columns and ambiguous group boundaries stay pending. Never verify a fixed-count fallback.
    return doc,fields,verified,detect_strike(im,xs,bands,warnings),merged_name_links(im,xs,bands,rows,fields) if verified else []
