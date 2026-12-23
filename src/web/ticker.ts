//画面が背面でも間引かれにくいよう、時刻の合図は別スレッドから送る。
setInterval(()=>postMessage(0),4);
