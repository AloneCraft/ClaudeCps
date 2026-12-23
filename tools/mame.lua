-- tools/script.ts と同じ操作を MAME に流し、指定の間隔で画面を保存する。
-- 画面なしの実行では入力の設定が届かないため、入力を読む番地の値を差し替える。
local every=tonumber(os.getenv("CPS1_EVERY") or "300")
local total=tonumber(os.getenv("CPS1_FRAMES") or "3000")
local play=os.getenv("CPS1_PLAY")=="1"
local frame=0
local function script(a)
    local pad={}
    if not play then return pad end
    if a>=300 and a<310 then pad.coin=true end
    if a>=600 and a<1100 then
        if a%100<10 then pad.start=true end
        if a%100>=50 and a%100<60 then pad.attack=true end
    end
    if a>=1100 then
        pad={right=true}
        if a%12<4 then pad.attack=true end
        if a%240<60 then pad.up=true end
        if a%240>=120 and a%240<180 then pad.down=true end
    end
    return pad
end
local space=manager.machine.devices[":maincpu"].spaces["program"]
system_tap=space:install_read_tap(0x800018,0x800019,"system",function(offset,data,mask)
    local pad=script(frame)
    if pad.coin then data=data&~0x0100 end
    if pad.start then data=data&~0x1000 end
    return data
end)
player_tap=space:install_read_tap(0x800000,0x800001,"player",function(offset,data,mask)
    local pad=script(frame)
    if pad.right then data=data&~0x01 end
    if pad.down then data=data&~0x04 end
    if pad.up then data=data&~0x08 end
    if pad.attack then data=data&~0x10 end
    return data
end)
subscription=emu.add_machine_frame_notifier(function()
    frame=frame+1
    if frame%every==0 then manager.machine.screens[":screen"]:snapshot(string.format("frame%05d.png",frame)) end
    if frame>=total then manager.machine:exit() end
end)
