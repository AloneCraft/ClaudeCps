-- tools/script.ts と同じ操作を MAME に流し、指定の間隔で画面を保存する。tools/mame.ts から使う。
-- 画面なしの実行では入力の設定が届かないため、入力を読む番地の値を差し替える。
local every=tonumber(os.getenv("CPS_EVERY") or "300")
local total=tonumber(os.getenv("CPS_FRAMES") or "3000")
local play=os.getenv("CPS_PLAY")=="1"
local opcodes=os.getenv("CPS_OPCODES")
frame=0
-- CPS2は鍵の代わりに、自作の側で解いた命令を渡す。最初の命令から読み直すために一度だけ再起動する
if opcodes and not cps_loaded then
    cps_loaded=true
    local share=manager.machine.memory.shares[":decrypted_opcodes"]
    local file=io.open(opcodes,"rb")
    local data=file:read("a")
    file:close()
    for at=0,#data-2,2 do share:write_u16(at,string.unpack(">I2",data,at+1)) end
    manager.machine:soft_reset()
end
-- 再起動するとこの台本も読み直される。前の回の数え役が残ると二重に数えてしまう
if subscription then subscription:unsubscribe() end
if reset_subscription then reset_subscription:unsubscribe() end
reset_subscription=emu.add_machine_reset_notifier(function() frame=0 end)
subscription=emu.add_machine_frame_notifier(function()
    frame=frame+1
    if frame%every==0 then manager.machine.screens[":screen"]:snapshot(string.format("frame%05d.png",frame)) end
    if frame>=total then manager.machine:exit() end
end)
local function script(a)
    local pad={}
    if a>=300 and a<310 then pad.coin=true end
    if a>=600 and a<1100 then
        if a%100<10 then pad.start=true end
        if a%100>=50 and a%100<60 then pad.attack=true end
    end
    if a>=1100 then
        pad={right=true}
        if a%90<8 then pad.attack=true end
    end
    return pad
end
if play then
    local space=manager.machine.devices[":maincpu"].spaces["program"]
    local player,system,coin,start=0x800000,0x800018,0x0100,0x1000
    if opcodes then player,system,coin,start=0x804000,0x804020,0x1000,0x0100 end
    system_tap=space:install_read_tap(system,system+1,"system",function(offset,data,mask)
        local pad=script(frame)
        if pad.coin then data=data&~coin end
        if pad.start then data=data&~start end
        return data
    end)
    player_tap=space:install_read_tap(player,player+1,"player",function(offset,data,mask)
        local pad=script(frame)
        if pad.right then data=data&~0x01 end
        if pad.attack then data=data&~0x10 end
        return data
    end)
end
