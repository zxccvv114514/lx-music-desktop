let toastEl: HTMLDivElement | null = null
let hideTimer: ReturnType<typeof setTimeout> | null = null

const ensureToastEl = (): HTMLDivElement => {
  if (toastEl && document.body.contains(toastEl)) return toastEl
  const el = document.createElement('div')
  Object.assign(el.style, {
    position: 'fixed',
    top: '56px',
    left: '50%',
    transform: 'translate(-50%, -8px)',
    maxWidth: '76vw',
    padding: '9px 18px',
    borderRadius: '999px',
    backgroundColor: 'rgba(18, 22, 32, 0.86)',
    color: '#ffffff',
    fontSize: '13px',
    lineHeight: '1.45',
    letterSpacing: '0.2px',
    boxShadow: '0 8px 26px rgba(0, 0, 0, 0.35)',
    border: '1px solid rgba(255, 255, 255, 0.14)',
    backdropFilter: 'blur(14px)',
    WebkitBackdropFilter: 'blur(14px)',
    zIndex: '99999',
    pointerEvents: 'none',
    opacity: '0',
    transition: 'opacity 0.24s ease, transform 0.24s ease',
    textAlign: 'center',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  })
  const host = document.getElementById('root') ?? document.body
  host.appendChild(el)
  toastEl = el
  return el
}

export const toast = (message: string, duration: 'short' | 'long' = 'short') => {
  if (!message) return
  const el = ensureToastEl()
  el.textContent = message
  el.style.opacity = '1'
  el.style.transform = 'translate(-50%, 0)'

  if (hideTimer) clearTimeout(hideTimer)
  const ms = duration === 'long' ? 4600 : 2400
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (toastEl) {
      toastEl.style.opacity = '0'
      toastEl.style.transform = 'translate(-50%, -8px)'
    }
  }, ms)
}
