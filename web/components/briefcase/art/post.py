"""
See scene.py. Fades each shadow out before the picture's edge, and saves the .webp the page uses: cut to what is drawn, top
and bottom, with the thing itself (not its shadow) in the middle from side to side. Empty space in the file would push the
page's words off centre.
"""
import sys
from PIL import Image
import numpy as np
for n in sys.argv[1:]:
    i=Image.open(f"{n}-a.png"); a=np.asarray(i).astype(float); h,w=a.shape[:2]
    y,x=np.mgrid[0:h,0:w]; e=np.minimum(np.minimum(x,w-1-x)/(w*.3),np.minimum(y,h-1-y)/(h*.22)).clip(0,1); e=e*e*(3-2*e)
    al=a[...,3]/255; solid=((al-.9)/.1).clip(0,1); a[...,3]*=solid+(1-solid)*e*.8
    ys,xs=np.nonzero(al>.9); below=np.nonzero(a[...,3].max(axis=1)>4)[0].max()
    a=np.pad(a,((0,0),(w,w),(0,0))); left=w+(int(xs.min())+int(xs.max())+1-w)//2; a=a[int(ys.min()):int(below)+1,left:left+w]
    o=Image.fromarray(a.round().astype("uint8")); o.save(f"{n}.webp",quality=88,method=6); print(n,o.size)
