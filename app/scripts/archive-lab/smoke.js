(async()=>{
  const flags=lowConfidenceColumns('竖线重检，请复核列位 低置信列 3,12 增资')
  if(flags.size!==2 || !flags.has(3) || !flags.has(12) || lowConfidenceColumns('文本待核').size) return false
  const canvas=document.createElement('canvas')
  canvas.width=900
  canvas.height=400
  const ctx=canvas.getContext('2d')
  ctx.fillStyle='white'
  ctx.fillRect(0,0,900,400)
  ctx.fillStyle='black'
  ctx.font='bold 85px Arial'
  ctx.fillText('TEST 12345',90,220)
  for(const type of ['image/png','image/jpeg']){
    const blob=await new Promise(done=>canvas.toBlob(done,type))
    const transfer=new DataTransfer()
    transfer.items.add(new File([blob],type==='image/png'?'synthetic.png':'synthetic.jpg',{type}))
    el('file').files=transfer.files
    el('file').dispatchEvent(new Event('change'))
    await el('read').onclick()
    await el('image').decode()
    const input=document.querySelector('#grid input')
    if(!input || !input.value.includes('12345') || !el('save').disabled) return false
    if(type==='image/png') continue
    el('checked').click()
    input.value='人工更正'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    if(!el('save').disabled || (await window.lab.list()).length) return false
    el('checked').click()
    if(el('save').disabled) return false
    await el('save').onclick()
  }
  await el('query').onclick()
  return el('history').textContent.includes('人工更正')
})()
