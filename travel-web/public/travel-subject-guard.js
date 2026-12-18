(() => {
  const ALLOWED_SUBJECTS = ['差旅费', '培训费']

  function enforceSubjectSelect() {
    const form = document.getElementById('settingsForm')
    if (!form) return
    const field = form.querySelector('[name="reimbursementSubject"]')
    if (!field || field.tagName === 'SELECT') return

    const current = String(field.value || '').trim()
    const select = document.createElement('select')
    select.name = 'reimbursementSubject'
    select.required = true
    select.setAttribute('aria-label', '默认记账科目')

    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.textContent = '请选择记账科目'
    select.appendChild(placeholder)

    for (const subject of ALLOWED_SUBJECTS) {
      const option = document.createElement('option')
      option.value = subject
      option.textContent = subject
      select.appendChild(option)
    }

    select.value = ALLOWED_SUBJECTS.includes(current) ? current : ''
    field.replaceWith(select)
  }

  document.addEventListener('submit', (event) => {
    const form = event.target
    if (!(form instanceof HTMLFormElement) || form.id !== 'settingsForm') return
    const subject = String(new FormData(form).get('reimbursementSubject') || '').trim()
    if (ALLOWED_SUBJECTS.includes(subject)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    window.alert('差旅报账记账科目只能选择“差旅费”或“培训费”')
  }, true)

  const observer = new MutationObserver(enforceSubjectSelect)
  observer.observe(document.documentElement, { childList: true, subtree: true })
  enforceSubjectSelect()
})()
