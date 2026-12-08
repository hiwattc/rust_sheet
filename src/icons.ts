// Toolbar icons (inline SVG, 16px, stroke = currentColor). Bundled: no network.

const svg = (body: string) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const I = {
  new: svg('<path d="M4 1.5h5l3 3v10H4z"/><path d="M9 1.5v3h3M8 8v4M6 10h4"/>'),
  open: svg('<path d="M1.5 4.5v8h11l2-5.5h-11l-2 5.5"/><path d="M1.5 4.5V3h4l1.5 1.5h5V7"/>'),
  save: svg('<path d="M2.5 2.5h9l2 2v9h-11z"/><path d="M5 2.5v3.5h5V2.5M5 13.5v-4h6v4"/>'),
  excel: svg('<rect x="2" y="2" width="12" height="12" rx="1.5"/><path d="M5.5 5.5l5 5M10.5 5.5l-5 5"/>'),
  undo: svg('<path d="M5 3.5L2 6.5l3 3"/><path d="M2 6.5h7.5a3.5 3.5 0 010 7H7"/>'),
  redo: svg('<path d="M11 3.5l3 3-3 3"/><path d="M14 6.5H6.5a3.5 3.5 0 000 7H9"/>'),
  alignLeft: svg('<path d="M2 3.5h12M2 6.5h8M2 9.5h12M2 12.5h8"/>'),
  alignCenter: svg('<path d="M2 3.5h12M4 6.5h8M2 9.5h12M4 12.5h8"/>'),
  alignRight: svg('<path d="M2 3.5h12M6 6.5h8M2 9.5h12M6 12.5h8"/>'),
  vTop: svg('<path d="M2 2.5h12M8 5v9M5.5 7.5L8 5l2.5 2.5"/>'),
  vMiddle: svg('<path d="M2 8h12M8 1.5v4M8 10.5v4M6 3.5l2 2 2-2M6 12.5l2-2 2 2"/>'),
  vBottom: svg('<path d="M2 13.5h12M8 2v9M5.5 8.5L8 11l2.5-2.5"/>'),
  wrap: svg('<path d="M2 3.5h12M2 7.5h9.5a2 2 0 010 4H8"/><path d="M9.5 9.5L7.5 11.5l2 2M2 11.5h3"/>'),
  border: svg('<rect x="2" y="2" width="12" height="12"/><path d="M8 2v12M2 8h12" stroke-dasharray="1.5 1.5"/>'),
  merge: svg('<rect x="1.5" y="3" width="13" height="10" rx="1"/><path d="M4 8h8M6 6l-2 2 2 2M10 6l2 2-2 2"/>'),
  fontColor: svg('<path d="M4.5 11L8 2.5 11.5 11M5.7 8h4.6"/>'),
  fill: svg('<path d="M3 8.5L8 3.5l5 5-4.5 4.5a1 1 0 01-1.4 0L3 8.9z"/><path d="M6 2l2 1.5"/>'),
  form: svg('<rect x="2.5" y="1.5" width="11" height="13" rx="1.5"/><path d="M5 5h6M5 8h6M5 11h3"/>'),
  template: svg('<rect x="2.5" y="1.5" width="11" height="13" rx="1.5"/><path d="M5 5h2M5 8h6M5 11h6" /><path d="M9.5 3.5l1 1 2-2"/>'),
  freeze: svg('<rect x="2" y="2" width="12" height="12"/><path d="M2 6h12M6 2v12" stroke-width="2"/>'),
  caret: '<svg viewBox="0 0 10 10" width="8" height="8"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  plus: svg('<path d="M8 3v10M3 8h10"/>'),
};
