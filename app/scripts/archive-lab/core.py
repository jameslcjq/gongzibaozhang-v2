import cv2 as cv, numpy as np, re
from PIL import Image, ImageOps
cv.setNumThreads(2)
def columns(n):
    a='序号 人员编号 姓名 性别 工作时间 '
    if n==26:
        a+='最高学历 工作年限 应计学龄 工作间断 变动时间 岗位等级 薪级 '
        b='小计 岗位工资 薪级工资 义教津贴1 义教津贴2'
    elif n==24:
        a+='工作年限 最高学历 岗位等级 起薪时间 '
        b='小计 岗位工资 薪级 薪级工资 义教津贴 义教补贴'
    else:return ['列'+str(i+1) for i in range(n)]
    return a.split()+[s+t for s in ['变动前','变动后'] for t in b.split()]+(['月增资额','起薪年月','补发月数','补发金额'] if n==26 else ['月增资额','补发月数','补发金额'])
def check(row):
    if len(row) not in (26,24):return '请核对版式'
    errors=[]
    try:
        num=lambda i: int(row[i] if row[i] not in ('--','—','-') else '0')
        x,y,d=(12,17,22) if len(row)==26 else (9,15,21)
        for start in (x,y):
            if num(start)!=sum(num(j) for j in range(start+1,start+y-x) if len(row)==26 or j!=start+2):errors.append('分项')
        if num(y)-num(x)!=num(d):errors.append('增资')
        if num(d)*num(-2)!=num(-1):errors.append('补发')
    except ValueError:errors.append('金额缺失或格式异常')
    if not row[2]:errors.append('核对续行')
    return ' '.join(errors)
def lines(a):
    ids=np.flatnonzero(a)
    return [int(np.mean(g)) for g in np.split(ids,np.flatnonzero(np.diff(ids)>10)+1) if len(g)]
def read(path):
    with Image.open(path) as im:
        im=ImageOps.exif_transpose(im).convert('RGB')
        im.thumbnail((3700,3700))
        return cv.cvtColor(np.asarray(im),cv.COLOR_RGB2BGR)
def grid(im):
    h,w=im.shape[:2]
    bw=(im[:,:,2]<155).astype('uint8')
    ys=lines(bw.mean(1)>.33)
    if len(ys)<5:return [],[]
    bands=[(a,b) for a,b in zip(ys,ys[1:]) if .014*w<b-a<.031*w]
    if len(bands)<3:return [],[]
    height=np.median([b-a for a,b in bands])
    bands=[(a,b) for a,b in bands if b-a>.76*height]
    top,end=bands[0][0],bands[-1][1]
    xs=lines(bw[top:end].mean(0)>.33)
    if len(xs)<5:return [],[]
    hits=np.flatnonzero(bw[ys].mean(0)>.42)
    if len(hits):
        if xs[0]-hits[0]>w*.012:xs.insert(0,int(hits[0]))
        if hits[-1]-xs[-1]>w*.012:xs.append(int(hits[-1]))
    rows=[(a,b) for a,b in bands if bw[a+6:b-6,xs[1]-5:xs[1]+6].max(1).mean()>.5]
    return xs,rows
def orient(im,metadata=None):
    h,w=im.shape[:2]
    m=cv.resize(im[:,:,2],(1800,round(h*1800/w)))
    seg=cv.HoughLinesP(cv.Canny(m,60,160),1,np.pi/1800,90,minLineLength=850,maxLineGap=15)
    angle=0
    if seg is not None and seg.size:
        x,y,u,v=seg.reshape(-1,4).T
        angle=float(np.median((np.degrees(np.arctan2(v-y,u-x))+45)%90-45))
    
    if abs(angle)>3:angle=0
    if metadata is not None:
        metadata['deskew']=angle if abs(angle)>.025 else 0
    if abs(angle)>.025:im=cv.warpAffine(im,cv.getRotationMatrix2D((w/2,h/2),angle,1),(w,h),borderValue=(255,)*3)
    for k in ([0,2] if w>h else [1,3]):
        pic=np.rot90(im,-k)
        candidate=roster_grid(pic)
        if candidate:return np.ascontiguousarray(pic),k,*candidate
    opts=[]
    for k in range(4):
        pic=np.rot90(im,-k)
        xs,rows=grid(pic)
        score=min(8,len(rows))
        if rows:
            a,b=rows[0]
            score+=5*(a>pic.shape[0]*.33)+6*(xs[1]-xs[0]<xs[3]-xs[2])
        opts.append((score,k,xs,rows))
    _,k,xs,rows=max(opts,key=lambda t:t[0])
    return np.ascontiguousarray(np.rot90(im,-k)),k,xs,rows

_engine=None
def parse(path,turn=None,metadata=None):
    global _engine
    from rapidocr_onnxruntime import RapidOCR
    if _engine is None:_engine=RapidOCR(intra_op_num_threads=2,inter_op_num_threads=1)
    im,k,xs,bands=orient(read(path),metadata)
    if turn is not None:
        im=np.ascontiguousarray(np.rot90(im,-turn))
        k=(k+turn)%4
        xs,bands=grid(im)
    out=[]
    if not bands:
        result,_=_engine(im)
        return im,k,[],[],[[r[1]] for r in result or []],['文本待核']*len(result or [])
    cells=[]
    coords=[]
    notes=[]
    for i,(a,b) in enumerate(bands):
        row=['']*(len(xs)-1)
        out.append(row)
        notes.append([])
        money=money_fields(xs)
        for j,(l,r) in enumerate(zip(xs,xs[1:])):
            cell=optimized(im[a:b,l:r,2],j) if j in money else crop_cell(im[a:b,l:r,2])
            if cell is None:continue
            if isinstance(cell,str):row[j]=cell;continue
            cells.append(cell)
            coords.append((i,j))
    if cells:
        results,_=_engine.text_rec(cells)
        if len(results)!=len(coords):
            raise ValueError('识别结果数量与单元格不一致')
        for (i,j),(t,p) in zip(coords,results):
            out[i][j]=t.strip()
            if not np.isfinite(p) or p<(.96 if j==2 else .91):notes[i].append(str(j+1))
    if metadata is not None:
        metadata['footer']=read_totals(im,xs,bands)
    keep=[i for i,r in enumerate(out) if is_detail(r)]
    return im,k,xs,[bands[i] for i in keep],[out[i] for i in keep],['低置信列 '+','.join(notes[i]) if notes[i] else '' for i in keep]




def roster_grid(pic):
    h,w=pic.shape[:2]
    if w<h:return
    bw=(pic[:,:,2]<155).astype('uint8')
    vs=cv.morphologyEx(bw,cv.MORPH_OPEN,np.ones((int(w*.011),1),np.uint8))
    xs=lines(vs[int(.41*h):int(.68*h)].mean(0)>.15)
    if len(xs)<15:return
    # Identify adjacent ID, name and gender columns by their width ratios.
    for start in [0,1]:
        d,e,f=np.diff(xs[start:start+4])
        if .026*w<d<.041*w and 1.1*d<e<1.31*d and .42*e<f<.59*e:break
    else:return
    hs=cv.morphologyEx(bw,cv.MORPH_OPEN,np.ones((1,50),np.uint8))
    y=[a for a in lines(hs.mean(1)>.065) if .36*h<a<.84*h]
    gap=np.diff(y)
    good=gap[(gap>.017*w)&(gap<.029*w)]
    if len(good)<5:return
    pitch=np.median(good)
    y0=y[0]
    n=round((y[-1]-y0)/pitch)-2
    if n not in (10,11):return
    edges=[]
    for t in np.linspace(y0,y[-1],n+3)[:n+1]:
        near=min(y,key=lambda v:abs(v-t))
        edges.append(near if abs(near-t)<.22*pitch else round(t))
    if start==0:xs.insert(0,max(0,xs[0]-round(.64*d)))
    hits=np.flatnonzero(hs[y].mean(0)>.36)
    if len(hits) and hits[-1]-xs[-1]>.012*w:
        ends=[np.flatnonzero(hs[max(0,t-5):t+6].max(0)) for t in y]
        right=int(np.median([v[-1] for v in ends if len(v)]))
        xs.append(max(int(hits[-1]),right))
    if xs[-1]-xs[-2]<w*.022 and xs[-1]<w*.98:
        xs.append(min(w,xs[-1]+round(d*1.1)))
    return xs,list(zip(edges,edges[1:]))

def crop_cell(roi):
    cut=roi[6:-6,8:-7]
    if not cut.size:return None
    cut=cut.copy()
    cut[:,(cut<145).mean(0)>.84]=255
    cut[(cut<145).mean(1)>.86,:]=255
    mask=(cut<145).astype("uint8")
    _,labels,stats,_=cv.connectedComponentsWithStats(mask)
    valid=(stats[:,4]>=13)&(stats[:,3]<cut.shape[0]*.96)
    valid[0]=False
    yy,xx=np.where(valid[labels])
    if len(xx)<14:return None
    c=cut[max(0,min(yy)-3):max(yy)+4,max(0,min(xx)-3):max(xx)+4]
    if c.shape[0]<9:return '--'
    return (cv.cvtColor(cv.copyMakeBorder(c,5,5,10,10,cv.BORDER_CONSTANT,value=255),cv.COLOR_GRAY2BGR))

def clean_cell(roi):
    h,w=roi.shape
    cut=roi[6:-6,8:-2].copy()
    if not cut.size:return None
    mask=(cut<125).astype('uint8')
    _,labels,s,_=cv.connectedComponentsWithStats(mask)
    x,y,a,b,area=s.T
    ok=(area>=22)&((a>3)|(b<.38*h))&(b<.78*h)&(a<.91*w)&(y+b>h*.21)&(y<h*.66)
    ok[0]=False
    if not ok.any():return None
    tall=ok&(b>h*.17)
    if not tall.any():
        return '--' if max(a[ok])>=7 and max(b[ok])<7 else None
    left,right=x[tall].min(),(x+a)[tall].max()
    top,bot=y[tall].min(),(y+b)[tall].max()
    valid=ok&(x+a>=left-6)&(x<=right+6)&(y+b>=top-4)&(y<=bot+4)
    cut[(mask>0)&~valid[labels]]=255
    c=cut[y[valid].min():(y+b)[valid].max(),x[valid].min():(x+a)[valid].max()]
    return cv.cvtColor(cv.copyMakeBorder(c,3,3,5,5,cv.BORDER_CONSTANT,value=255),cv.COLOR_GRAY2BGR)

def optimized(roi,j):
    if j<4:return crop_cell(roi)
    c=clean_cell(roi)
    return crop_cell(roi) if c is None else c


def layout(xs):
    n=len(xs)-1
    if n==26 and xs[6]-xs[5] < (xs[2]-xs[1])*1.15:return 'annual' if xs[10]-xs[9] < xs[2]-xs[1] else 'post'
    if n==27:return 'extended'
    if n==25 and xs[11]-xs[10] < (xs[2]-xs[1])*.75:return 'grade'
    return 'default'

def money_fields(xs):
    tag=layout(xs)
    if tag=='default' and len(xs)==27:return {12,17,22,25}
    if tag=='default' and len(xs)==25:return {9,15,21,23}
    return set()

def headers(n,xs):
    tag=layout(xs)
    if tag=='default' or len(xs)!=n+1:return columns(n)
    prefix='序号 人员编号 姓名 性别 工作时间 '
    if tag=='grade':prefix+='应计学龄 最高学历'
    else:prefix+='工作年限 应计学龄 最高学历'
    if tag=='extended':prefix+=' 教护龄 提高10%'
    if tag in ('annual','extended'):prefix+=' 岗位 上年考核'
    block='小计 岗位工资 薪级 薪级工资 义教津贴 义教补贴'
    if tag in ('grade','post'):block='小计 岗位 岗位工资 薪级 薪级工资 义教津贴 义教补贴'
    suffix='月增资额 起薪年月 补发月数 补发金额' if tag!='extended' else '月增资额 补发月数 补发金额'
    fields=prefix.split()+[p+t for p in ('变动前','变动后') for t in block.split()]+suffix.split()
    return fields if len(fields)==n else columns(n)

def validate(row,xs):
    if layout(xs)=='default':return check(row)
    if len(row)!=len(xs)-1:return '请核对版式'
    data=dict(zip(headers(len(row),xs),row))
    try:
        delta=int(data['月增资额'])
        if int(data['变动后小计'])-int(data['变动前小计'])!=delta:return '增资'
        if int(data['补发月数'])*delta!=int(data['补发金额'].replace('--','0')):return '补发'
    except (KeyError,ValueError):return '金额待核'
    return ''

def is_detail(row):
    if len(row) not in (24,25,26,27):return any(row[1:])
    if re.search(r'[0-9]{2}',row[1]) or re.search(r'[一-鿿]{2}',row[2]):return True
    return sum(bool(re.search(r'[0-9]{2}',s)) for s in row[4:])>=2


TOTAL_FIELDS=('变动前小计','变动后小计','月增资额','补发金额')


def read_totals(im,xs,bands):
    names=headers(len(xs)-1,xs)
    if not all(name in names for name in TOTAL_FIELDS):
        return []
    top,end=bands[-1]
    pitch=end-top
    cells=[]
    locations=[]
    result=[['']*4 for _ in range(2)]
    for i in range(2):
        y=end+i*pitch
        for j,name in enumerate(TOTAL_FIELDS):
            col=names.index(name)
            roi=im[y:y+pitch,xs[col]:xs[col+1],2]
            cell=clean_cell(roi)
            if isinstance(cell,np.ndarray):
                cells.append(cell)
                locations.append((i,j))
    if cells:
        for (i,j),(text,score) in zip(locations,_engine.text_rec(cells)[0]):
            if re.fullmatch(r'-?[0-9]+',text):
                result[i][j]=text
    return result
