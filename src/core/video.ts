//CPS1とCPS2の画像の合成。 MAMEの cps1_v.cpp と cps2.cpp を参考にした。
//license:BSD-3-Clause
//copyright-holders:Paul Leaman, Andreas Naive, Nicola Salmoria
//ライセンスの全文は LICENSES.txt にある。
import type {BoardConfig,RomSet} from "./romset.ts";
export const WIDTH=384;
export const HEIGHT=224;
/** 画面の左上にあたる、基板の座標。 */
const ORIGIN_X=64,ORIGIN_Y=16;
export interface VideoState{
    gfxRam:Uint16Array;
    cpsA:Uint16Array;
    cpsB:Uint16Array;
    /** 取り込み済みのスプライト一覧。 */
    objects:Uint16Array;
    palette:Uint32Array;
    /** CPS2だけが使う、スプライトの重ね順と位置の設定。 */
    output:Uint16Array;
    frames:number;
}
const SPRITES=0;
/** 機種表での種類のビットと、番号を8x8画素単位にするためのずらし。 */
const SHIFT=[1,0,1,3];
const OCCUPIED=0x80;
export function gfxBase(register:number,boundary:number):number{
    return ((register*256&~(boundary-1))&0x3ffff)>>>1;
}
/** 番号から画像ROMの位置への対応を、先に全部作っておく。-1は何も出ない。 */
function buildCodes(config:BoardConfig,type:number):Int32Array{
    const table=new Int32Array(0x10000);
    for(let code=0;code<0x10000;code++){
        const shifted=code<<SHIFT[type];
        table[code]=-1;
        for(const [types,from,to,bank] of config.ranges){
            if(shifted>=from&&shifted<=to&&types>>type&1){
                let base=0;
                for(let a=0;a<bank;a++){base+=config.bankSizes[a];}
                table[code]=(base+(shifted&(config.bankSizes[bank]-1)))>>SHIFT[type];
                break;
            }
        }
    }
    return table;
}
export class Renderer{
    readonly frame=new Uint32Array(WIDTH*HEIGHT);
    /** CPS1ではスプライトより手前の画素、CPS2では描いた背景の印とスプライトの済み印。 */
    private readonly marks=new Uint8Array(WIDTH*HEIGHT);
    private readonly config:BoardConfig;
    private readonly gfx:Uint8Array;
    private readonly stars:Uint8Array|null;
    private readonly system:number;
    private readonly codes:Int32Array[];
    private from=0;
    private to=HEIGHT;
    constructor(roms:RomSet){
        this.config=roms.info.config;
        this.gfx=roms.gfx;
        this.stars=roms.stars;
        this.system=roms.info.system;
        this.codes=[0,1,2,3].map(type=>buildCodes(this.config,type));
    }
    /** パレットの位置レジスタへ書かれたときに、表示用の色を作り直す。 */
    buildPalette(state:VideoState):void{
        const base=gfxBase(state.cpsA[5],0x400);
        let at=base;
        const control=state.cpsB[this.config.paletteControl>>1];
        for(let page=0;page<6;page++){
            if(control>>page&1){
                for(let a=0;a<0x200;a++){
                    const value=state.gfxRam[at++];
                    const bright=0x0f+((value>>12)<<1);
                    const r=((value>>8&15)*0x11*bright/0x2d)|0;
                    const g=((value>>4&15)*0x11*bright/0x2d)|0;
                    const b=((value&15)*0x11*bright/0x2d)|0;
                    state.palette[page*0x200+a]=(0xff000000|b<<16|g<<8|r)>>>0;
                }
            }else if(at!==base){
                at+=0x200;
            }
        }
    }
    /** 指定した範囲の行を描く。CPS2は画面の途中で設定が変わるので、分けて呼ぶ。 */
    render(state:VideoState,from=0,to=HEIGHT):void{
        if(from>=to){return;}
        this.from=from;
        this.to=to;
        this.applyKludge(state);
        const control=state.cpsB[this.config.layerControl>>1];
        const layers=[control>>6&3,control>>8&3,control>>10&3,control>>12&3];
        this.marks.fill(0,from*WIDTH,to*WIDTH);
        if(this.system===2){
            this.frame.fill(0xff000000,from*WIDTH,to*WIDTH);
            this.renderCps2(state,layers);
            return;
        }
        this.frame.fill(state.palette[0xbff],from*WIDTH,to*WIDTH);
        if(this.stars){this.renderStars(state,this.stars);}
        for(let a=0;a<4;a++){
            const layer=layers[a];
            if(layer===0){
                this.spritesCps1(state);
            }else{
                let front=0;
                if(a<3&&layers[a+1]===0){front=1;}
                this.tilemap(state,layer,0,front);
            }
        }
    }
    /** 1画面を描き終えたときに呼ぶ。画面の反転はここでまとめて行う。 */
    finish(state:VideoState):void{
        if(state.cpsA[0x11]&0x8000){this.frame.reverse();}
    }
    private applyKludge(state:VideoState):void{
        const kludge=this.config.kludge;
        if(!kludge){return;}
        const low=kludge&15;
        if(low===1||low===2){state.cpsA[0]=0x9100;}
        if(kludge===0x88){
            state.cpsB[0x30/2]=0x3f;
            state.cpsA[0x11]=0x3e;
            state.cpsA[2]=0x90c0;
            state.cpsA[3]=0x9100;
            state.cpsA[5]=0x9140;
        }
        if(kludge&0x80){this.buildPalette(state);}
    }
    /** 海賊版の基板で、背景の横位置がずれている分。 */
    private scrollOffset(layer:number):number{
        const kludge=this.config.kludge;
        if(!kludge){return 0;}
        if(kludge===0x88){return [4,6,10][layer-1];}
        switch(kludge&15){
            case 1:return [-0x0c,-0x0e,-0x10][layer-1];
            case 2:return -0x10;
            case 3:return [-0x08,-0x0b,-0x0c][layer-1];
            case 14:return [-0x46,-0x40,-0x46][layer-1];
            case 15:return -0x40;
            default:return 0;
        }
    }
    private renderCps2(state:VideoState,layers:number[]):void{
        const order=state.output[2];
        let priorities=layers.map(layer=>order>>4*layer&15);
        //CPS1の方式のスプライトは使わないので、並びから抜く
        for(let a=0;a<3;a++){
            if(layers[a]===0){
                layers[a]=layers[a+1];
                layers[a+1]=0;
                priorities[a]=priorities[a+1];
            }
        }
        priorities=priorities.slice(0,3);
        const [p0,p1,p2]=priorities;
        let mask0=0xaa,mask1=0xcc;
        if(p0>p1){mask0&=~0x88;}
        if(p0>p2){mask0&=~0xa0;}
        if(p1>p2){mask1&=~0xc0;}
        const hidden=[0xff];
        for(let a=1;a<8;a++){
            if(a<=p0&&a<=p1&&a<=p2){
                hidden.push(0xfe);
                continue;
            }
            let mask=0;
            if(a<=p0){mask|=mask0;}
            if(a<=p1){mask|=mask1;}
            if(a<=p2){mask|=0xf0;}
            hidden.push(mask);
        }
        for(let a=0;a<3;a++){
            if(layers[a]){this.tilemap(state,layers[a],1<<a,0);}
        }
        this.spritesCps2(state,hidden);
    }
    /** paintは描いた画素に足す印。frontは、優先の設定がある色だけに付ける印。 */
    private tilemap(state:VideoState,layer:number,paint:number,front:number):void{
        const {cpsA,cpsB,gfxRam,palette}=state,{config,gfx,marks,frame}=this;
        const video=cpsA[0x11];
        if(!(cpsB[config.layerControl>>1]&config.layerEnable[layer-1])){return;}
        if(layer===2&&!(video&4)){return;}
        if(layer===3&&!(video&8)){return;}
        const base=gfxBase(cpsA[layer],0x4000),codes=this.codes[layer];
        const tile=4<<layer;
        const scrollX=cpsA[4+layer*2]+this.scrollOffset(layer),scrollY=cpsA[5+layer*2];
        const limit=tile*64-1;
        const rowScroll=layer===2&&(video&1)!==0;
        const other=gfxBase(cpsA[4],0x800);
        const color=layer*0x20;
        const bits=[5,4,3][layer-1],mask=(1<<bits)-1;
        const priorities=config.priority.map(address=>{
            if(address<0||!front){return 0;}
            return cpsB[address>>1];
        });
        for(let y=this.from;y<this.to;y++){
            const worldY=(y+ORIGIN_Y+scrollY)&limit;
            const row=worldY/tile|0;
            const rowOffset=(row&mask)+((row&~mask&0x3f)<<6);
            let shift=scrollX;
            if(rowScroll){shift+=gfxRam[other+((y+ORIGIN_Y+cpsA[0x10])&0x3ff)];}
            const startX=(ORIGIN_X+shift)&limit;
            let column=startX/tile|0;
            let out=y*WIDTH-(startX%tile);
            const end=(y+1)*WIDTH;
            const inRow=worldY%tile;
            while(out<end){
                const index=rowOffset+((column&0x3f)<<bits);
                const attribute=gfxRam[base+index*2+1];
                let raw=gfxRam[base+index*2];
                if(layer===3){raw&=0x3fff;}
                const code=codes[raw];
                if(code>=0){
                    let line=inRow;
                    if(attribute&0x40){line=tile-1-line;}
                    let source:number;
                    if(layer===1){
                        source=code*128+line*16+(index>>5&1)*8;
                    }else if(layer===2){
                        source=code*256+line*16;
                    }else{
                        source=code*1024+line*32;
                    }
                    if(source>=gfx.length){source%=gfx.length;}
                    const paletteBase=(color+(attribute&0x1f))*16;
                    const priority=priorities[attribute>>7&3];
                    const from=Math.max(0,y*WIDTH-out),to=Math.min(tile,end-out);
                    let at=source+from,step=1;
                    if(attribute&0x20){
                        at=source+tile-1-from;
                        step=-1;
                    }
                    for(let x=out+from;x<out+to;x++){
                        const pen=gfx[at];
                        at+=step;
                        if(pen!==15){
                            frame[x]=palette[paletteBase+pen];
                            marks[x]|=paint;
                        }
                        if(priority>>pen&1){marks[x]=1;}
                    }
                }
                out+=tile;
                column++;
            }
        }
    }
    private renderStars(state:VideoState,rom:Uint8Array):void{
        const {cpsA,cpsB,palette}=state,{config}=this;
        const enabled=cpsB[config.layerControl>>1],time=state.frames>>4;
        //奥の星から順に描く。並びは 表示の設定,ROM内の位置,横,縦,色
        for(const [bit,part,scrollX,scrollY,color] of [[3,4,14,15,0xa00],[4,0,12,13,0x800]]){
            if(!(enabled&config.layerEnable[bit])){continue;}
            for(let a=0;a<0x1000;a++){
                const value=rom[a*8+part];
                if((value&0x1f)===0x0f){continue;}
                const x=((a>>8)*32-cpsA[scrollX]+(value&0x1f))&0x1ff,y=((a&0xff)-cpsA[scrollY])&0xff;
                const sx=x-ORIGIN_X,sy=y-ORIGIN_Y;
                if(sx<0||sx>=WIDTH||sy<this.from||sy>=this.to){continue;}
                let count=16;
                if(value&0x80){count=15;}
                this.frame[sy*WIDTH+sx]=palette[color+((value&0xe0)>>1)+time%count];
            }
        }
    }
    private spritesCps1(state:VideoState):void{
        const {objects}=state,{config}=this;
        let end=0;
        const otherMark=(config.kludge&15)===3;
        while(end<0x400){
            if(otherMark){
                if(objects[end+1]>=0x8000){break;}
            }else if((objects[end+3]&0xff00)===0xff00){
                break;
            }
            end+=4;
        }
        const codes=this.codes[SPRITES];
        for(let a=0;a<end;a+=4){
            let at=a;
            //先頭の項目がいちばん手前になる。一部の海賊版は逆
            if(config.kludge&0x40){at=end-4-a;}
            this.block(state,codes[objects[at+2]],objects[at],objects[at+1],objects[at+3],0x1ff,0,0,2);
        }
    }
    private spritesCps2(state:VideoState,hidden:number[]):void{
        const {objects,output}=state;
        const shiftX=output[4],shiftY=output[5];
        let end=0;
        while(end<objects.length&&objects[end+1]<0x8000&&objects[end+3]<0xff00){end+=4;}
        //後ろの項目ほど手前になる
        for(let a=end-4;a>=0;a-=4){
            let x=objects[a],y=objects[a+1];
            const attribute=objects[a+3],code=objects[a+2]+((y&0x6000)<<3),mask=hidden[x>>13&7];
            if(attribute&0x80){
                x+=shiftX;
                y+=shiftY;
            }
            this.block(state,code,x,y,attribute,0x3ff,64-shiftX,16-shiftY,mask);
        }
    }
    private block(state:VideoState,code:number,x:number,y:number,attribute:number,wrap:number,offsetX:number,offsetY:number,mask:number):void{
        if(code<0){return;}
        const color=attribute&0x1f,flipX=attribute&0x20,flipY=attribute&0x40;
        const columns=(attribute>>8&15)+1,rows=(attribute>>12&15)+1;
        for(let row=0;row<rows;row++){
            const top=((y+row*16+offsetY)&wrap)-ORIGIN_Y;
            if(top<=this.from-16||top>=this.to){continue;}
            for(let column=0;column<columns;column++){
                const left=((x+column*16+offsetX)&wrap)-ORIGIN_X;
                if(left<=-16||left>=WIDTH){continue;}
                let cx=column,cy=row;
                if(flipX){cx=columns-1-column;}
                if(flipY){cy=rows-1-row;}
                let tile=(code&~0xf)+((code+cx)&0xf)+0x10*cy;
                if(wrap===0x3ff&&attribute&0x60){tile=code+cx+0x10*cy;}
                this.sprite(state,tile,color,flipX,flipY,left,top,mask);
            }
        }
    }
    /** 先に描いたスプライトほど手前になる。背景に隠れた画素も、後ろのスプライトには譲らない。 */
    private sprite(state:VideoState,code:number,color:number,flipX:number,flipY:number,left:number,top:number,mask:number):void{
        const {gfx,frame,marks}=this,palette=state.palette;
        let source=code*256;
        if(source>=gfx.length){source%=gfx.length;}
        const fromY=Math.max(this.from-top,0),toY=Math.min(this.to-top,16),fromX=Math.max(-left,0),toX=Math.min(WIDTH-left,16);
        for(let line=fromY;line<toY;line++){
            let row=line;
            if(flipY){row=15-line;}
            let at=source+row*16+fromX,step=1;
            if(flipX){
                at=source+row*16+15-fromX;
                step=-1;
            }
            let out=(top+line)*WIDTH+left+fromX;
            for(let column=fromX;column<toX;column++){
                const pen=gfx[at];
                at+=step;
                if(pen!==15){
                    const mark=marks[out];
                    if(!(mark&OCCUPIED)){
                        if(!(mask>>mark&1)){frame[out]=palette[color*16+pen];}
                        marks[out]=mark|OCCUPIED;
                    }
                }
                out++;
            }
        }
    }
}
