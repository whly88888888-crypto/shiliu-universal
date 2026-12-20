export function browserPage(path,ua=navigator.userAgent){
  return (/\bEdg\//.test(ua)?'edge':'chrome')+'://'+path
}
