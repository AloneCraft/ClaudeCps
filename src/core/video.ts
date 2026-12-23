export const WIDTH=384;
export const HEIGHT=224;
/** 画面の左上にあたる、基板の座標。 */
const ORIGIN_X=64,ORIGIN_Y=16;
export interface VideoState{
    gfx:Uint8Array;
    gfxRam:Uint16Array;
    cpsA:Uint16Array;
    cpsB:Uint16Array;
    /** 前の画面の終わりに取り込んだスプライト一覧。 */
    objects:Uint16Array;
    palette:Uint32Array;
}
/** CPS-B-04のレジスタ位置(語単位)。 */
const LAYER_CONTROL=0x2e/2,PRIORITY=[0x26/2,0x30/2,0x28/2,0x32/2],PALETTE_CONTROL=0x2a/2;
const LAYER_ENABLE=[0x02,0x04,0x08];
/** 画像ROMの割り当て(S224B)。8x8画素単位の番号の範囲。 */
const RANGES=[[0x0000,0x43ff],[0x4400,0x4bff],[0x6000,0x7fff],[0x4c00,0x5fff]];
const SPRITES=0,SCROLL1=1,SCROLL2=2,SCROLL3=3;
const SHIFT=[1,0,1,3];
function mapCode(type:number,code:number):number{
    const shifted=code<<SHIFT[type];
    const range=RANGES[type];
    if(shifted<range[0]||shifted>range[1]){return -1;}
    return (shifted&0x7fff)>>SHIFT[type];
}
export function gfxBase(register:number,boundary:number):number{
    return ((register*256&~(boundary-1))&0x3ffff)>>>1;
}
/** パレットの位置レジスタへ書かれたときに、表示用の色を作り直す。 */
export function buildPalette(state:VideoState):void{
    const base=gfxBase(state.cpsA[5],0x400);
    let at=base;
    const control=state.cpsB[PALETTE_CONTROL];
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
export class Renderer{
    readonly frame=new Uint32Array(WIDTH*HEIGHT);
    /** スプライトより手前に出す背景の画素。 */
    private readonly front=new Uint8Array(WIDTH*HEIGHT);
    render(state:VideoState):void{
        const control=state.cpsB[LAYER_CONTROL];
        const layers=[control>>6&3,control>>8&3,control>>10&3,control>>12&3];
        this.frame.fill(state.palette[0xbff]);
        this.front.fill(0);
        for(let a=0;a<4;a++){
            const layer=layers[a];
            if(layer===0){
                this.sprites(state);
            }else{
                this.tilemap(state,layer,a<3&&layers[a+1]===0);
            }
        }
    }
    private tilemap(state:VideoState,layer:number,mark:boolean):void{
        const {cpsA,cpsB,gfx,gfxRam,palette}=state;
        const video=cpsA[0x11];
        if(!(cpsB[LAYER_CONTROL]&LAYER_ENABLE[layer-1])){return;}
        if(layer===2&&!(video&4)){return;}
        if(layer===3&&!(video&8)){return;}
        const base=gfxBase(cpsA[layer],0x4000);
        const tile=4<<layer;
        const scrollX=cpsA[4+layer*2],scrollY=cpsA[5+layer*2];
        const limit=tile*64-1;
        const rowScroll=layer===2&&(video&1)!==0;
        const other=gfxBase(cpsA[4],0x800);
        const color=layer*0x20;
        const bits=[5,4,3][layer-1],mask=(1<<bits)-1;
        const frame=this.frame,front=this.front;
        for(let y=0;y<HEIGHT;y++){
            const worldY=(y+ORIGIN_Y+scrollY)&limit;
            const row=worldY/tile|0;
            const rowOffset=(row&mask)+((row&~mask&0x3f)<<6);
            let shift=scrollX;
            if(rowScroll){shift+=gfxRam[other+((worldY+cpsA[0x10]-scrollY+0x400)&0x3ff)];}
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
                const code=mapCode(layer,raw);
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
                    const paletteBase=(color+(attribute&0x1f))*16;
                    const priority=cpsB[PRIORITY[attribute>>7&3]];
                    const flip=attribute&0x20;
                    const from=Math.max(0,y*WIDTH-out),to=Math.min(tile,end-out);
                    for(let x=from;x<to;x++){
                        let at=x;
                        if(flip){at=tile-1-x;}
                        const pen=gfx[source+at];
                        if(pen!==15){
                            frame[out+x]=palette[paletteBase+pen];
                            if(mark&&(priority>>pen&1)){front[out+x]=1;}
                        }
                    }
                }
                out+=tile;
                column++;
            }
        }
    }
    private sprites(state:VideoState):void{
        const objects=state.objects;
        let end=0;
        while(end<objects.length&&(objects[end+3]&0xff00)!==0xff00){end+=4;}
        //先頭の項目がいちばん手前になるように、後ろから描く
        for(let a=end-4;a>=0;a-=4){
            const x=objects[a],y=objects[a+1],attribute=objects[a+3];
            const code=mapCode(SPRITES,objects[a+2]);
            if(code<0){continue;}
            const color=attribute&0x1f,flipX=attribute&0x20,flipY=attribute&0x40;
            const columns=(attribute>>8&15)+1,rows=(attribute>>12)+1;
            if(!(attribute&0xff00)){
                this.sprite(state,code,color,flipX,flipY,x&0x1ff,y&0x1ff);
                continue;
            }
            for(let row=0;row<rows;row++){
                for(let column=0;column<columns;column++){
                    let cx=column,cy=row;
                    if(flipX){cx=columns-1-column;}
                    if(flipY){cy=rows-1-row;}
                    const tile=(code&~0xf)+((code+cx)&0xf)+0x10*cy;
                    this.sprite(state,tile,color,flipX,flipY,(x+column*16)&0x1ff,(y+row*16)&0x1ff);
                }
            }
        }
    }
    private sprite(state:VideoState,code:number,color:number,flipX:number,flipY:number,x:number,y:number):void{
        const left=x-ORIGIN_X,top=y-ORIGIN_Y;
        if(left<=-16||left>=WIDTH||top<=-16||top>=HEIGHT){return;}
        const {gfx,palette}=state;
        const source=code*256;
        if(source>=gfx.length){return;}
        const frame=this.frame,front=this.front;
        for(let line=0;line<16;line++){
            const sy=top+line;
            if(sy<0||sy>=HEIGHT){continue;}
            let row=line;
            if(flipY){row=15-line;}
            for(let column=0;column<16;column++){
                const sx=left+column;
                if(sx<0||sx>=WIDTH){continue;}
                let at=column;
                if(flipX){at=15-column;}
                const pen=gfx[source+row*16+at];
                const out=sy*WIDTH+sx;
                if(pen!==15&&!front[out]){frame[out]=palette[color*16+pen];}
            }
        }
    }
}
