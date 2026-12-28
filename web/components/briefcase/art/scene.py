"""The pictures on Briefcase's start, empty and problem pages (foundation/page/start.tsx) and in Settings, made for it as one set: ink,
off-white paper and one blue. Names: contacts organizations bin folder shared clock search silicon unplugged mailbox, and
drive upload on Settings (bucket inbox flag are only in playground/settings).
With Blender, from this folder; post.py then fades the shadows and writes the .webp files:
  for name in bin folder; do blender -b -P scene.py -- $name $name-a.png 96 720; done; python3 post.py bin folder"""
import bpy, math, random, sys
from mathutils import Vector
a=sys.argv[sys.argv.index('--')+1:]; which,out=a[0],a[1]; samples=int(a[2]) if len(a)>2 else 48; W=int(a[3]) if len(a)>3 else 720
random.seed(7)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
def mat(name,hexv,rough=.6,metal=0,emit=0,coat=0):
    m=bpy.data.materials.new(name); m.use_nodes=True; b=m.node_tree.nodes['Principled BSDF']
    c=[int(hexv[i:i+2],16)/255 for i in (0,2,4)]; c=[x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in c]
    b.inputs['Base Color'].default_value=(*c,1); b.inputs['Roughness'].default_value=rough; b.inputs['Metallic'].default_value=metal
    b.inputs['Coat Weight'].default_value=coat
    if emit: b.inputs['Emission Color'].default_value=(*c,1); b.inputs['Emission Strength'].default_value=emit
    return m
ink=mat('ink','2B2B2D',.38,coat=.25); blue=mat('blue','1F48D8',.5); white=mat('white','FFFEFC',.75); steel=mat('steel','C9CACC',.28,.9)
papers=[mat(f'p{i}',h,.85) for i,h in enumerate(['FFFEFB','F9F6EF','FDFBF6','F4F0E6','FFFFFE'])]
def finish(o,m,bevel=0,seg=4):
    o.data.materials.append(m)
    if bevel:
        b=o.modifiers.new('b','BEVEL'); b.width=bevel; b.segments=seg; b.limit_method='ANGLE'
    for p in o.data.polygons: p.use_smooth=True
    w=o.modifiers.new('w','WEIGHTED_NORMAL'); w.keep_sharp=True
    return o
def box(loc,size,m,bevel=.01,rot=(0,0,0)):
    bpy.ops.mesh.primitive_cube_add(size=1,location=loc,rotation=rot); o=bpy.context.object; o.scale=size
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True); return finish(o,m,bevel)
def cyl(loc,r,h,m,bevel=.01,rot=(0,0,0),v=96):
    bpy.ops.mesh.primitive_cylinder_add(radius=r,depth=h,location=loc,rotation=rot,vertices=v); return finish(bpy.context.object,m,bevel)
def prism(pts,x,t,m,bevel=.02):
    """A flat plate: a polygon in y,z standing at x, t thick."""
    n=len(pts); vs=[(x-t/2,y,z) for y,z in pts]+[(x+t/2,y,z) for y,z in pts]
    fs=[tuple(range(n))[::-1],tuple(range(n,2*n))]+[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
    me=bpy.data.meshes.new('pl'); me.from_pydata(vs,[],fs); me.update(); o=bpy.data.objects.new('pl',me); sc.collection.objects.link(o)
    bpy.context.view_layer.objects.active=o; bpy.ops.object.select_all(action='DESELECT'); o.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode='OBJECT')
    return finish(o,m,bevel)
def round_rect(x0,z0,x1,z1,q,k=8):
    c=[(x1-q,z1-q,0),(x0+q,z1-q,1),(x0+q,z0+q,2),(x1-q,z0+q,3)]
    return [(x+q*math.cos((d+i/k)*math.pi/2),z+q*math.sin((d+i/k)*math.pi/2)) for x,z,d in c for i in range(k+1)]
def panel(pts,t,loc,rot,m,bevel=.006,flip=False):
    """A sheet: a polygon in x,z facing the viewer, t thick, turned about its foot."""
    o=prism([(x,z) for x,z in pts],0,t,m,bevel); 
    for v in o.data.vertices: a,b,c=v.co; v.co=(b,a,c)
    o.data.flip_normals(); o.location=loc; o.rotation_euler=(-rot[0]+(math.radians(0)),rot[1],rot[2]) if not flip else (-rot[0],0,0); return o
def lathe(prof,m,k=160):
    vs=[(r*math.cos(2*math.pi*i/k),r*math.sin(2*math.pi*i/k),z) for i in range(k) for r,z in prof]; n=len(prof)
    fs=[(i*n+j,((i+1)%k)*n+j,((i+1)%k)*n+j+1,i*n+j+1) for i in range(k) for j in range(n-1)]
    me=bpy.data.meshes.new('l'); me.from_pydata(vs,[],fs); me.update(); o=bpy.data.objects.new('l',me); sc.collection.objects.link(o)
    me.materials.append(m)
    for p in me.polygons: p.use_smooth=True
    me.set_sharp_from_angle(angle=math.radians(40)); return o
def tube(pts,r,m):
    cu=bpy.data.curves.new('t','CURVE'); cu.dimensions='3D'; cu.bevel_depth=r; cu.bevel_resolution=8; cu.resolution_u=24; cu.use_fill_caps=True; sp=cu.splines.new('NURBS'); sp.points.add(len(pts)-1)
    for p,c in zip(sp.points,pts): p.co=(*c,1)
    sp.use_endpoint_u=True; sp.order_u=4; o=bpy.data.objects.new('t',cu); sc.collection.objects.link(o); cu.materials.append(m); return o
if which=='contacts':
    zc=1.32; cw=1.5; R0,R1=.26,1.08
    def card(ang,m,tab=None,r1=R1,w=cw):
        # A card with rounded outer corners, standing on the axle along x.
        c=.07; h=[(-w/2,R0),(w/2,R0),(w/2,r1-c)]+[(w/2-c+c*math.cos(t),r1-c+c*math.sin(t)) for t in (math.pi/8*k for k in range(1,5))]+[(-w/2+c-c*math.sin(t),r1-c+c*math.cos(t)) for t in (math.pi/8*k for k in range(0,5))]
        if tab is not None:
            tx=-w/2+.2+tab*(w-.4); i=h.index((w/2-c+c*math.cos(math.pi/2),r1-c+c*math.sin(math.pi/2)))
            h[i+1:i+1]=[(tx+.15,r1),(tx+.12,r1+.12),(tx-.12,r1+.12),(tx-.15,r1)]
        n=len(h); t=.011; vs=[]
        for s in (-t/2,t/2):
            for x,r in h: vs.append((x,r*math.sin(ang)+s*math.cos(ang),zc+r*math.cos(ang)-s*math.sin(ang)))
        fs=[tuple(range(n))[::-1],tuple(range(n,2*n))]+[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
        me=bpy.data.meshes.new('c'); me.from_pydata(vs,[],fs); me.update(); o=bpy.data.objects.new('c',me); sc.collection.objects.link(o); me.materials.append(m)
    # The wheel is open towards the viewer near the top: the cards fall to either side of the one being read.
    N=92; gap=math.radians(44); mid=math.radians(-34); full=2*math.pi-gap
    for i in range(N):
        ang=mid+gap/2+full*i/(N-1)+random.uniform(-.008,.008)
        tab=None; m=random.choice(papers); r=R1-random.uniform(0,.035)
        if i%8==4: tab=((i//8)*.21+.05)%1; m=blue if i in (4,52) else papers[3]
        card(ang,m,tab,r)
    # Who is on the card being read: a photo and three lines.
    a0=mid+gap/2; d=.012
    def on(x,rr): return Vector((x,rr*math.sin(a0)-d*math.cos(a0),zc+rr*math.cos(a0)+d*math.sin(a0)))
    grey=mat('line','B9B6AE',.9); dark=mat('name','5B5A57',.9)
    def flat(x,rr,w,h,m):
        me=bpy.data.meshes.new('f'); me.from_pydata([on(x,rr),on(x+w,rr),on(x+w,rr+h),on(x,rr+h)],[],[(0,1,2,3)]); o=bpy.data.objects.new('f',me); sc.collection.objects.link(o); me.materials.append(m)
    def disc(x,rr,q,m,k=48):
        me=bpy.data.meshes.new('d'); me.from_pydata([on(x+q*math.cos(2*math.pi*i/k),rr+q*math.sin(2*math.pi*i/k)) for i in range(k)],[],[tuple(range(k))]); o=bpy.data.objects.new('d',me); sc.collection.objects.link(o); me.materials.append(m)
    disc(-.47,.8,.125,blue); flat(-.24,.83,.5,.052,dark); flat(-.24,.725,.72,.036,grey); flat(-.58,.55,1.06,.03,grey); flat(-.58,.46,.8,.03,grey)
    # Ink ends, held by two plates on a base.
    cyl((0,0,zc),.25,cw+.16,ink,.02,(0,math.pi/2,0))
    for s in (-1,1):
        x=s*(cw/2+.12)
        prism([(-.62,.12),(.62,.12),(.2,zc+.1),(.1,zc+.2),(-.1,zc+.2),(-.2,zc+.1)],x,.09,ink,.03)
        cyl((x+s*.14,0,zc),.31,.2,ink,.045,(0,math.pi/2,0)); cyl((x+s*.245,0,zc),.2,.02,steel,.008,(0,math.pi/2,0))
    box((0,0,.08),(cw+.62,1.6,.16),ink,.07)
    target=(.02,0,1.12)
elif which=='organizations':
    def tower(cx,cy,w,d,floors,bays,sbays,z0=.16,fh=.27):
        h=floors*fh+.14; box((cx,cy,z0+h/2),(w,d,h),white,.014)
        glass=mat('glass','39404E',.16,coat=.4); lit=mat('lit','FFE2A3',.5,emit=.55)
        for f in range(floors):
            z=z0+.1+f*fh+fh/2
            for b in range(bays):
                if f==0 and door and cx==0 and abs(b-(bays-1)/2)<1: continue
                x=cx-w/2+w*(b+.5)/bays; box((x,cy-d/2+.004,z),(w/bays*.62,.03,fh*.62),lit if random.random()<.16 else glass,.004)
            for b in range(sbays):
                y=cy-d/2+d*(b+.5)/sbays; box((cx+w/2-.004,y,z),(.03,d/sbays*.62,fh*.62),lit if random.random()<.16 else glass,.004)
        box((cx,cy,z0+h+.025),(w+.05,d+.05,.05),white,.012); return z0+h+.05
    door=True
    box((0,0,.08),(3.1,2.3,.16),ink,.07)
    top=tower(0,.12,1.02,.86,7,5,4); door=False
    tower(-.95,.2,.8,.7,3,4,3); t2=tower(.93,.24,.74,.62,4,4,3)
    box((0,-.47,.52),(.5,.36,.05),blue,.014); box((0,-.3,.33),(.3,.03,.33),mat('dr','23262D',.2,coat=.4),.004)
    for s in (-1,1): cyl((s*.2,-.61,.33),.014,.36,steel,0,v=24)
    box((.12,.2,top+.09),(.36,.32,.18),white,.012); cyl((-.28,.3,top+.32),.011,.64,steel,0,v=16)
    box((-.135,.3,top+.55),(.28,.012,.16),blue,.004)
    box((0,-.86,.165),(.42,.56,.012),papers[3],.003)
    leaf=mat('leaf','A9B8A0',.9)
    for x,y,r in [(-1.3,-.6,.17),(-.98,-.78,.13),(-.62,-.62,.15),(.66,-.64,.16),(1.02,-.8,.13),(1.3,-.58,.17)]:
        cyl((x,y,.26),.018,.22,mat('tr','8B7B69',.9),0,v=12); bpy.ops.mesh.primitive_uv_sphere_add(radius=r,location=(x,y,.3+r),segments=48,ring_count=24); finish(bpy.context.object,leaf)
    target=(.02,0,1.12)
elif which=='bin':
    # An empty wire bin, and the one sheet that missed it.
    wire=lambda pts,q: tube(pts,q,ink)
    for k in range(40):
        a=2*math.pi*k/40
        for turn in (.42,-.42): tube([(( .56+.27*t)*math.cos(a+turn*t),(.56+.27*t)*math.sin(a+turn*t),.08+1.42*t) for t in (0,.25,.5,.75,1)],.0095,ink)
    for z,q,R in ((.08,.03,.56),(1.5,.035,.835)):
        bpy.ops.mesh.primitive_torus_add(location=(0,0,z),major_radius=R,minor_radius=q,major_segments=160,minor_segments=24); finish(bpy.context.object,ink)
    cyl((0,0,.06),.55,.05,ink,.01)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3,radius=.25,location=(1.02,-.62,.215)); o=bpy.context.object
    for v in o.data.vertices: v.co*=random.uniform(.8,1.06)
    o.data.materials.append(blue)
    target=(.2,0,.72)
elif which=='folder':
    # An open folder in a stand, nothing in it yet.
    box((0,0,.08),(2.5,1.35,.16),ink,.07)
    box((0,-.2,.2),(2.1,.08,.12),ink,.03); box((0,.3,.24),(2.1,.09,.2),ink,.03)
    panel(round_rect(-1,0,1,1.42,.09),.03,(0,.12,.17),(.12,0,0),papers[0])
    panel(round_rect(-.92,1.2,-.2,1.62,.08),.028,(0,.122,.17),(.12,0,0),blue)
    panel(round_rect(-1,0,1,1.12,.09),.03,(0,-.12,.17),(-.5,0,0),papers[3])
    target=(.02,0,.86)
elif which=='shared':
    # An open envelope with a letter in it.
    box((0,0,.08),(2.3,1.05,.16),ink,.07)
    t=(-.12,0,0); at=(0,.0,.16)
    panel(round_rect(-.95,0,.95,1.22,.06),.03,(0,.08,.16),t,papers[3])
    panel([(-.93,1.18),(.93,1.18),(.1,1.86),(0,1.9),(-.1,1.86)],.022,(0,.09,.16),t,papers[1])
    panel(round_rect(-.8,.3,.8,1.66,.05),.02,(0,.045,.16),t,papers[4])
    for z,w,m in ((1.47,.62,mat('n','5B5A57',.9)),(1.33,1.1,mat('l','B9B6AE',.9))): panel([(-.62,z-.025),(-.62+w,z-.025),(-.62+w,z+.025),(-.62,z+.025)],.004,(0,.032,.16),t,m,0)
    panel([(-.95,.03),(-.92,0),(.92,0),(.95,.03),(.95,1.2),(.08,.52),(0,.49),(-.08,.52),(-.95,1.2)],.03,(0,.008,.16),t,papers[0])
    cyl((0,-.098,.16+.5),.15,.05,blue,.018,(math.pi/2-.12,0,0))
    target=(.02,0,1.02)
elif which=='clock':
    # A desk clock.
    box((0,0,.08),(1.5,.95,.16),ink,.07); box((0,0,.25),(.5,.3,.26),ink,.04)
    f=(math.pi/2,0,0); z=1.24
    cyl((0,0,z),.98,.42,ink,.07,f,192); cyl((0,-.2,z),.86,.03,papers[4],.006,f,192)
    for k in range(12):
        a=k*math.pi/6; L=.15 if k%3==0 else .08
        box((.76*math.sin(a)-0*L,-.222,z+.76*math.cos(a)),(.03 if k%3==0 else .02,.012,L),ink if k%3==0 else mat('tick','B9B6AE',.9),.002,(0,a,0))
    def hand(a,L,w,y,m,back=.12):
        c=(L-back)/2; box((c*math.sin(a),y,z+c*math.cos(a)),(w,.02,L+back),m,.008,(0,a,0))
    hand(math.radians(-55),.46,.06,-.24,ink); hand(math.radians(55),.66,.045,-.262,ink); hand(math.radians(160),.7,.018,-.284,blue,.2)
    cyl((0,-.29,z),.05,.05,blue,.01,f)
    target=(.02,0,1.13)
elif which=='search':
    # A magnifying glass over blank cards.
    box((0,.1,.08),(2.4,1.5,.16),ink,.07)
    for k,(x,y,rz) in enumerate(((-.2,.52,.05),(-.05,.36,-.03),(-.12,.2,.02))): panel(round_rect(-.85,0,.85,1.25,.07),.022,(x,y,.16),(-.14,rz,0),papers[(k*3+1)%5])
    zc=1.02; f=(math.pi/2-.1,0,0); x=.34; y=-.3
    bpy.ops.mesh.primitive_torus_add(location=(x,y,zc),rotation=f,major_radius=.6,minor_radius=.07,major_segments=160,minor_segments=32); finish(bpy.context.object,ink)
    g=mat('lens','DCE7FF',.05,coat=1); g.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value=.24
    cyl((x,y,zc),.56,.03,g,.01,f,128)
    a=math.radians(38); d=Vector((math.sin(a),0,-math.cos(a)))
    p=Vector((x,y,zc))+d*.95; cyl(p,.085,.55,blue,.035,(0,-a,0)); p=Vector((x,y,zc))+d*.68; cyl(p,.055,.12,steel,.01,(0,-a,0))
    target=(.08,0,.9)
elif which=='silicon':
    # A small Silicon, waiting.
    box((0,0,.08),(1.7,1.3,.16),ink,.07)
    box((0,0,.55),(.86,.62,.72),papers[0],.16); cyl((0,0,.98),.16,.16,ink,.02)
    box((0,0,1.5),(1.42,.92,.92),papers[0],.24); box((0,-.45,1.5),(1.12,.08,.6),ink,.035)
    for s in (-1,1):
        cyl((s*.26,-.5,1.52),.095,.03,mat('eye','4F7BFF',.4,emit=.9),.008,(math.pi/2,0,0)); cyl((s*.75,0,1.5),.17,.14,ink,.03,(0,math.pi/2,0))
        box((s*.52,-.02,.6),(.17,.24,.5),papers[3],.075)
    cyl((0,0,2.1),.022,.32,steel,0); bpy.ops.mesh.primitive_uv_sphere_add(radius=.09,location=(0,0,2.3),segments=48,ring_count=24); finish(bpy.context.object,blue)
    cyl((0,-.315,.62),.09,.03,blue,.008,(math.pi/2,0,0))
    target=(.02,0,1.18)
elif which=='unplugged':
    # A plug that has come out of its socket.
    X=(0,math.pi/2,0); z=.42
    box((-.95,0,z),(.95,.72,.72),papers[0],.16); box((-.46,0,z),(.06,.6,.6),ink,.02)
    for s in (-1,1): cyl((-.428,s*.15,z),.06,.02,mat('hole','0C0C0D',.9),0,X)
    box((.78,0,z),(.6,.6,.6),blue,.14); box((.45,0,z),(.08,.48,.48),blue,.03)
    for s in (-1,1): cyl((.27,s*.15,z),.045,.34,steel,.015,X)
    cyl((1.14,0,z),.13,.2,ink,.03,X); cyl((-1.48,0,z),.13,.2,ink,.03,X)
    tube([(1.2,0,z),(1.7,0,z-.02),(1.95,.5,.1),(1.35,1.25,.07),(.5,1.15,.07),(.1,1.75,.07),(1.0,2.3,.07)],.065,ink)
    tube([(-1.52,0,z),(-2.0,0,z-.02),(-2.2,-.45,.1),(-1.7,-1.05,.07),(-.8,-.95,.07),(-.35,-1.35,.07)],.065,ink)
    target=(0,.1,.35)
elif which=='mailbox':
    # An open, empty mailbox.
    box((0,0,.08),(1.35,1.35,.16),ink,.07); box((0,0,.62),(.2,.2,1.0),papers[3],.025)
    n=20; w=.46; h=.5; arch=[(-w,0),(w,0)]+[(w*math.cos(math.pi*k/n),h+w*math.sin(math.pi*k/n)) for k in range(n+1)]
    inner=[(x*.9,.045+zz*.93) for x,zz in arch]
    L=1.5; vs=[]; m=len(arch)
    for y,ring in ((-L/2,inner),(-L/2,arch),(L/2,arch),(-L/2,inner),(L/2-.06,inner)): vs+=[(x,y,1.12+zz) for x,zz in ring]
    fs=[]
    for a,b in ((0,1),(1,2),(4,3)):
        for i in range(m): j=(i+1)%m; fs.append((a*m+i,a*m+j,b*m+j,b*m+i))
    fs+=[tuple(range(2*m,3*m)),tuple(range(4*m,5*m))]
    me=bpy.data.meshes.new('mb'); me.from_pydata(vs,[],fs); me.update(); o=bpy.data.objects.new('mb',me); sc.collection.objects.link(o)
    finish(o,papers[0]); o.modifiers.clear(); o.data.set_sharp_from_angle(angle=math.radians(35))
    dk=mat('inside','3A3A3D',.8); me=bpy.data.meshes.new('in'); me.from_pydata([(x*.995,L/2-.08,1.12+zz) for x,zz in inner],[],[tuple(range(m))]); o=bpy.data.objects.new('in',me); sc.collection.objects.link(o); me.materials.append(dk)
    panel(arch,.05,(0,-L/2-.03,1.13),(math.radians(-100)+math.pi*0,0,0),papers[3],.012,flip=True)
    prism([(.06,1.42),(.14,1.42),(.14,2.06),(-.2,2.06),(-.2,1.84),(.06,1.84)],w+.07,.03,blue,.008); cyl((w+.05,.1,1.12+.36),.06,.05,steel,.01,(0,math.pi/2,0))
    target=(.05,0,1.18)
elif which=='drive':
    # Two drives, one on the other, both on.
    for i,z in enumerate((.36,.98)):
        box((0,0,z),(2.1,1.45,.54),papers[0],.12); box((0,-.71,z),(1.8,.06,.3),ink,.025)
        cyl((.7,-.75,z),.06,.03,mat('on%d'%i,'4F7BFF',.4,emit=.9),.008,(math.pi/2,0,0))
        for k in range(5): box((-.68+k*.17,-.745,z),(.07,.02,.16),steel,.004)
    for sx in (-1,1):
        for sy in (-1,1): cyl((sx*.8,sy*.5,.05),.12,.1,ink,.02)
    box((0,0,.67),(1.8,1.2,.1),ink,.02)
    target=(.02,0,.64)
elif which=='upload':
    # A cloud with an arrow going up into it.
    bpy.ops.object.select_all(action='DESELECT'); parts=[]
    for x,z,r in ((-.78,.95,.42),(-.28,1.24,.6),(.38,1.12,.52),(.86,.9,.37),(0,.92,.45),(.45,.86,.36),(-.42,.86,.36)):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=r,location=(x,.15,z),segments=64,ring_count=32); parts.append(bpy.context.object)
    for o in parts: o.select_set(True)
    bpy.ops.object.join(); o=bpy.context.object
    m=o.modifiers.new('r','REMESH'); m.mode='VOXEL'; m.voxel_size=.03; sm=o.modifiers.new('s','SMOOTH'); sm.iterations=14; sm.factor=.6
    m.use_smooth_shade=True; o.data.materials.append(papers[0])
    panel([(-.13,0),(.13,0),(.13,.62),(.36,.62),(0,1.02),(-.36,.62),(-.13,.62)],.2,(0,-.55,.12),(0,0,0),blue,.04)
    target=(.02,0,.95)
elif which=='bucket':
    # A bucket with papers in it.
    lathe([(0,.1),(.58,.1),(.6,.12),(.83,1.42),(.88,1.44),(.88,1.5),(.8,1.5),(.57,.18),(0,.18)],papers[0])
    lathe([(.665,.42),(.68,.42),(.715,.62),(.7,.62)],ink)
    tube([(-.86,0,1.4),(-.95,-.25,1.75),(-.6,-.5,2.15),(0,-.6,2.3),(.6,-.5,2.15),(.95,-.25,1.75),(.86,0,1.4)],.035,ink)
    for x,y,rz,m in ((-.2,.18,.12,papers[3]),(.22,.1,-.14,blue),(-.05,-.08,.03,papers[4])): panel(round_rect(-.4,0,.4,1.2,.05),.03,(x,y,.62),(-.08,rz,0),m)
    target=(0,0,1.14)
elif which=='inbox':
    # A letter tray with something new in it.
    box((0,0,.08),(2.2,1.6,.1),ink,.04)
    for x in (-1.06,1.06): box((x,0,.32),(.08,1.6,.5),ink,.035)
    box((0,.77,.32),(2.2,.08,.5),ink,.035)
    for i in range(7): box((random.uniform(-.03,.03),-.06+random.uniform(-.03,.03),.17+i*.04),(1.8,1.45,.022),papers[i%5],.006,(0,0,random.uniform(-.03,.03)))
    box((.08,-.2,.5),(1.35,.92,.05),blue,.015,(0,0,.1)); 
    o=box((.08,-.2,.533),(.34,.34,.02),papers[4],.006,(0,0,.1))
    target=(0,0,.32)
elif which=='flag':
    # A flag, to call someone over.
    cyl((-.55,0,.08),.5,.16,ink,.05); cyl((-.55,0,1.15),.05,2.1,steel,.02); bpy.ops.mesh.primitive_uv_sphere_add(radius=.085,location=(-.55,0,2.24),segments=48,ring_count=24); finish(bpy.context.object,ink)
    n=40; vs=[]; 
    for i in range(n+1):
        x=1.35*i/n; y=.13*math.sin(x*4.4)
        for yy in (-.02,.02):
            for z in (1.25,2.08): vs.append((-.5+x,y+yy,z-.06*x))
    fs=[]
    for i in range(n):
        a=i*4; b=a+4; fs+=[(a,b,b+1,a+1),(a+3,b+3,b+2,a+2),(a+1,b+1,b+3,a+3),(a+2,b+2,b,a)]
    fs+=[(0,1,3,2),(n*4+2,n*4+3,n*4+1,n*4)]
    me=bpy.data.meshes.new('fl'); me.from_pydata(vs,[],fs); me.update(); o=bpy.data.objects.new('fl',me); sc.collection.objects.link(o); finish(o,blue)
    target=(.02,0,1.14)
# Light: one big soft window from the upper left, a weak fill, a white room.
def area(loc,size,power):
    l=bpy.data.lights.new('l','AREA'); l.size=size; l.energy=power; o=bpy.data.objects.new('l',l); o.location=loc; sc.collection.objects.link(o)
    o.rotation_euler=(Vector((0,0,1))-Vector(loc)).to_track_quat('-Z','Y').to_euler()
area((-4,-3.5,6),3.2,430); area((5,-3,3),4,90); area((1,5,5),3,160)
w=bpy.data.worlds.new('w'); sc.world=w; w.use_nodes=True; w.node_tree.nodes['Background'].inputs[0].default_value=(1,1,1,1); w.node_tree.nodes['Background'].inputs[1].default_value=.7
bpy.ops.mesh.primitive_plane_add(size=30); bpy.context.object.is_shadow_catcher=True
cam=bpy.data.cameras.new('c'); co=bpy.data.objects.new('c',cam); sc.collection.objects.link(co); sc.camera=co; cam.lens=85
co.location=(4.4,-8.8,4.4) if which=='organizations' else (4.6,-8.6,4.6); co.rotation_euler=(Vector(target)-co.location).to_track_quat('-Z','Y').to_euler()
cam.lens={'organizations':66,'unplugged':74,'bin':96,'shared':84,'folder':84}.get(which,84)
r=sc.render; r.engine='CYCLES'; r.resolution_x=W; r.resolution_y=int(W*.75); r.film_transparent=True; r.image_settings.file_format='PNG'; r.image_settings.color_mode='RGBA'; r.filepath=out
sc.view_settings.view_transform='AgX'; sc.view_settings.look='AgX - Medium High Contrast'; sc.view_settings.exposure=.55
sc.cycles.samples=samples; sc.cycles.use_denoising=True
p=bpy.context.preferences.addons.get('cycles')
try:
    p.preferences.compute_device_type='METAL'; p.preferences.get_devices(); [setattr(d,'use',True) for d in p.preferences.devices]; sc.cycles.device='GPU'
except Exception as e: print('CPU',e)
bpy.ops.render.render(write_still=True)
