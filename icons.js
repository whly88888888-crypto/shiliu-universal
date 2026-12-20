// Static path data only. Never interpolate page-provided text into markup.
const paths={
  list:'M8 6h12M8 12h12M8 18h12M3.5 6h.5m-.5 6h.5m-.5 6h.5',
  play:'M6 4 20 12 6 20Z',
  copy:'M9 9h11v12H9z M15 6V3H4v12h2',
  save:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  close:'M5 5l14 14m0-14L5 19',
  check:'M4 12l5 5L20 6',
  arrow:'m9 5 7 7-7 7',
  video:'M3 5h18v14H3zM10 9l5 3-5 3z',
  tune:'M3 7h9m4 0h5M3 17h4m4 0h10M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  live:'M4 6a10 10 0 0 0 0 12M20 6a10 10 0 0 1 0 12M7.5 8.5a6 6 0 0 0 0 7m9-7a6 6 0 0 1 0 7M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  pause:'M8 5v14M16 5v14',
  retry:'M3.5 10a8.5 8.5 0 1 1 1.3 7M3.5 4v6h6',
  clear:'M4 6h16m-11 0V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7',
  folder:'M3 5h6l2 2h10v12H3Z',
  source:'M12 5H5v14h14v-7M11 13 20 4m-6 0h6v6'
}
// Lucide icons. See vendor/Lucide-LICENSE.txt.
const library={
 "automatic": [
  [
   "path",
   {
    "d": "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"
   }
  ]
 ],
 "matched": [
  [
   "circle",
   {
    "cx": "12",
    "cy": "12",
    "r": "10"
   }
  ],
  [
   "path",
   {
    "d": "m9 12 2 2 4-4"
   }
  ]
 ],
 "down": [
  [
   "path",
   {
    "d": "m6 9 6 6 6-6"
   }
  ]
 ],
 "folder": [
  [
   "path",
   {
    "d": "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
   }
  ]
 ],
 "save": [
  [
   "path",
   {
    "d": "M12 15V3"
   }
  ],
  [
   "path",
   {
    "d": "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"
   }
  ],
  [
   "path",
   {
    "d": "m7 10 5 5 5-5"
   }
  ]
 ],
 "list": [
  [
   "path",
   {
    "d": "M3 5h.01"
   }
  ],
  [
   "path",
   {
    "d": "M3 12h.01"
   }
  ],
  [
   "path",
   {
    "d": "M3 19h.01"
   }
  ],
  [
   "path",
   {
    "d": "M8 5h13"
   }
  ],
  [
   "path",
   {
    "d": "M8 12h13"
   }
  ],
  [
   "path",
   {
    "d": "M8 19h13"
   }
  ]
 ],
 "check": [
  [
   "path",
   {
    "d": "M20 6 9 17l-5-5"
   }
  ]
 ],
 "arrow": [
  [
   "path",
   {
    "d": "m9 18 6-6-6-6"
   }
  ]
 ]
}
export function icon(kind){
  const ns='http://www.w3.org/2000/svg'
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('class','ico')
  svg.setAttribute('aria-hidden','true')
  if(library[kind]){
    for(const [tag,attrs] of library[kind]){
      const el=document.createElementNS(ns,tag)
      for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value)
      svg.append(el)
    }
    return svg
  }
  path.setAttribute('d',paths[kind])
  svg.append(path)
  return svg
}
for(const el of document.querySelectorAll('[data-icon]'))el.prepend(icon(el.dataset.icon))
