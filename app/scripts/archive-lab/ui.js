function lowConfidenceColumns(warning){
  const match = /低置信列 ([0-9,]+)/.exec(warning)
  return new Set(match ? match[1].split(',').map(Number) : [])
}
const el = id=>document.getElementById(id)
let file, result, url, cancelled
function clearReview(){
  result = null
  el('grid').replaceChildren()
  el('checked').checked = false
  el('checked').disabled = el('save').disabled = true
}
el('file').onchange = ()=>{
  clearReview()
  if(url) URL.revokeObjectURL(url)
  el('image').removeAttribute('src')
  file = el('file').files[0]
  if(!file || !['image/png','image/jpeg'].includes(file.type) || !file.size || file.size>12582912) file=null
  el('read').disabled = !file
  el('status').textContent = file?'可以识别':'请选择符合限制的图片'
}
el('image').onclick = ()=>el('image').classList.toggle('large')
el('cancel').onclick = ()=>{ cancelled=true; window.lab.cancel() }
el('read').onclick = async()=>{
  clearReview()
  cancelled=false
  el('file').disabled = el('read').disabled = true
  el('cancel').disabled = false
  el('status').textContent='正在本机识别…'
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const r = cancelled ? null : await window.lab.read(bytes)
    if(!r || cancelled) throw Error()
    if(url) URL.revokeObjectURL(url)
    el('image').src = url = URL.createObjectURL(new Blob([bytes],{type:file.type}))
    const grid = el('grid')
    const tr = grid.insertRow()
    for(const title of ['提示',...r.headings]){
      const th=document.createElement('th')
      th.textContent=title
      tr.append(th)
    }
    r.rows.forEach((row,i)=>{
      const line=grid.insertRow()
      line.insertCell().textContent=r.warnings[i]
      const flagged = lowConfidenceColumns(r.warnings[i])
      for(const [j,s] of row.entries()){
        const input=document.createElement('input')
        input.type='text'
        input.value=s
        const label = '第'+(i+1)+'行 '+r.headings[j]
        input.setAttribute('aria-label',label)
        if(flagged.has(j+1)){
          input.classList.add('uncertain')
          input.title=label+' · 识别置信度低，请核对原图'
        }
        input.maxLength=4096
        line.insertCell().append(input)
      }
    })
    result=r
    el('checked').disabled=false
    const hint = [24,25,26,27].includes(r.headings.length) ? '候选表格' : '未知版式，仅供对照'
    el('status').textContent=hint+' · '+r.rows.length+' 行待复核 · 顺时针旋转 '+r.turn*90+'°'
  } catch { el('status').textContent=cancelled?'已取消':'识别失败，请检查图片或引擎后重试' }
  finally { el('file').disabled=el('read').disabled=false; el('cancel').disabled=true }
}
el('grid').oninput=()=>{ el('checked').checked=false; el('save').disabled=true }
el('checked').onchange=()=>{ el('save').disabled=!result || !el('checked').checked }
el('save').onclick=async()=>{
  if(!result || !el('checked').checked) return
  const rows=Array.from(el('grid').rows).slice(1).map(tr=>Array.from(tr.querySelectorAll('input'),i=>i.value))
  el('save').disabled=true
  const job=result.job
  const ok=await window.lab.confirm(job,rows)
  if(result?.job!==job) return
  if(ok) clearReview()
  el('status').textContent=ok?'本页已确认':'保存失败，请检查重复页或复核内容'
}
el('query').onclick=async()=>{
  const list=await window.lab.list()
  el('history').textContent=list?.map(r=>r.confirmed_at+' UTC　'+r.sha.slice(0,12)+'　'+r.reviewed).join('\n') || '暂无已确认页'
}



