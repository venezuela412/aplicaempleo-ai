// Sistema de notificaciones toast ligero basado en eventos (sin prop-drilling).
// Cualquier componente puede llamar a showToast() y App.jsx los renderiza.

let _id = 0;
export function showToast(message, type = 'info', duration = 3600) {
  const id = ++_id;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('aplicaempleo:toast', {
      detail: { id, message, type, duration }
    }));
  }
  return id;
}
