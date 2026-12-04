class SlotSwitchCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block=new Int16Array(640);
    this.offset=0;
  }
  process(inputs) {
    const channel=inputs[0]?.[0];
    if(!channel)return true;
    for(const sample of channel){
      this.block[this.offset++]=Math.round(Math.max(-1,Math.min(1,sample))*32767);
      if(this.offset===this.block.length){
        this.port.postMessage(this.block,[this.block.buffer]);
        this.block=new Int16Array(640);
        this.offset=0;
      }
    }
    return true;
  }
}
registerProcessor('slotswitch-capture',SlotSwitchCapture);

