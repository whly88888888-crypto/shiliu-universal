// Keep the directory separate from the basename throughout the transfer.
// Only a folder the user typed in extension UI can reach chrome.downloads.
const invalid=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/
const reserved=/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i
const size=s=>new TextEncoder().encode(s).length
const unsafe=part=>!part||part!==part.trim()||invalid.test(part)||/^\.|\.$/.test(part)||reserved.test(part)
export function downloadFolder(value=''){
  if(typeof value!=='string')throw Error('保存位置无效。')
  const folder=value.trim()
  if(!folder)return ''
  const parts=folder.split('/')
  if(folder==='~'||folder.startsWith('~/')||parts.some(unsafe)||parts.length>8)
    throw Error('请填写下载目录下的子文件夹，例如「课程/第一章」，或留空。')
  if(parts.some(s=>size(s)>200)||size(folder)>420)throw Error('子文件夹名称过长，请缩短。')
  return folder
}
export function namedVideo(value,format){
  if(typeof value!=='string'||!/^(?:mp4|webm|flv|f4v|mov|m4v|mkv|avi|wmv|3gp|3g2|ogv|mpg|mpeg)$/.test(format))
    throw Error('文件名或视频格式无效。')
  const stem=value.trim().replace(new RegExp('(?:\\.'+format+')+$','i'),'').trim()
  if(!stem)throw Error('请填写文件名，或点「恢复原名」。')
  if(unsafe(stem))throw Error('文件名不能以点开头或结尾，请去掉路径或特殊符号。')
  if(size(stem)>232)throw Error('文件名过长，请缩短后再下载。')
  return stem+'.'+format
}
export function chromePath(folder,filename){
  const dir=downloadFolder(folder)
  if(typeof filename!=='string'||unsafe(filename))throw Error('请检查文件名。')
  return dir?dir+'/'+filename:filename
}
export function folderHistory(folder,previous){
  return [...new Set([folder,...(Array.isArray(previous)?previous:[])].filter(value=>{
    try{return !!value&&downloadFolder(value)===value}catch{return false}
  }))].slice(0,6)
}
