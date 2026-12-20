export class Control {
  #controller=new AbortController()
  #pending=new Set()
  signal=this.#controller.signal
  paused=false
  finish=false
  rate=1
  concurrency=3
  constructor(progress,notify){this.progress=progress;this.notify=notify}
  async wait(){
    this.signal.throwIfAborted()
    while(this.paused && !this.finish){
      await new Promise(resolve=>this.#pending.add(resolve))
      this.signal.throwIfAborted()
    }
  }
  async recover(err){
    this.signal.throwIfAborted()
    if(this.finish) return
    this.pause(err)
    await this.wait()
  }
  pause(error){
    if(this.finish||this.signal.aborted)return
    this.paused=true
    this.remotePause?.(true)
    this.notify(error)
  }
  resume(){
    this.paused=false
    this.remotePause?.(false)
    for(const wake of this.#pending)wake()
    this.#pending.clear()
    this.notify()
  }
  stop(){this.finish=true;this.resume()}
  cancel(){this.#controller.abort();this.resume()}
}
