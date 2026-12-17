"""Runs the real Fusion export script against a tiny fake Fusion, to test it without Fusion installed.
Every fake object refuses to be changed, so a script that edited the design would fail here."""
import os
import sys
import types

out, script = sys.argv[1], sys.argv[2]
said = []


class Fixed:
    """Stands in for a Fusion object: readable, never writable."""
    def __init__(self, **kw):
        self.__dict__.update(kw)

    def __setattr__(self, k, v):
        raise AssertionError('the script tried to change ' + k)


P = lambda x, y, z: Fixed(x=x, y=y, z=z)


def body(name, lo, hi, offset=(0, 0, 0), empty=False):
    # corner points in the part's own position; the box is where the part really is (cm)
    pts = [c for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2]) for c in (x, y, z)]
    tri = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]
    mesh = Fixed(triangleCount=12, nodeCoordinatesAsFloat=pts, normalVectorsAsFloat=[0.0, 0.0, 1.0] * 8, nodeIndices=tri)
    calc = types.SimpleNamespace(setQuality=lambda q: True, calculate=lambda: mesh)
    return Fixed(name=name, meshManager=Fixed(displayMeshes=Fixed(bestMesh=None if empty else mesh), createMeshCalculator=lambda: calc),
                 boundingBox=Fixed(minPoint=P(*[a + b for a, b in zip(lo, offset)]), maxPoint=P(*[a + b for a, b in zip(hi, offset)])))


def occ(name, path, bodies=(), kids=(), offset=(0, 0, 0), grounded=False):
    m = [1, 0, 0, offset[0], 0, 1, 0, offset[1], 0, 0, 1, offset[2], 0, 0, 0, 1]
    return Fixed(name=name, fullPathName=path, isGrounded=grounded, bRepBodies=list(bodies), childOccurrences=list(kids), transform2=Fixed(asArray=lambda: m))


JT = Fixed(SliderJointType=2, RigidJointType=0)
limits = lambda lo, hi: Fixed(isMinimumValueEnabled=lo is not None, minimumValue=lo or 0, isMaximumValueEnabled=hi is not None, maximumValue=hi or 0)
slide = lambda d, v, lo, hi: Fixed(jointType=2, slideLimits=limits(lo, hi), slideDirectionVector=P(*d), slideValue=v)
joint = lambda name, a, b, motion, off=False: Fixed(name=name, occurrenceOne=a, occurrenceTwo=b, jointMotion=motion, isSuppressed=off, assemblyContext=None)

frame = occ('Frame:1', 'Frame:1', [body('Body1', (0, 0, 0), (60, 5, 70))], grounded=True)
spindle = occ('Spindle:1', 'Gantry:1+Spindle:1', [body('Body1', (0, 0, 0), (8, 26, 8), (10, 20, 30), empty=True)], offset=(10, 20, 30))
gantry = occ('Gantry:1', 'Gantry:1', [], [spindle])
root = Fixed(name='Test <CNC>', bRepBodies=[], occurrences=[frame, gantry], allRigidGroups=[Fixed(isSuppressed=False, occurrences=[frame, gantry])],
             allJoints=[joint('Y', gantry, frame, slide((0, 0, 1), 1.5, 0, 33)), joint('Off', gantry, frame, slide((1, 0, 0), 0, 0, 5), True), joint('Fixed', gantry, frame, Fixed(jointType=0))],
             allAsBuiltJoints=[joint('Free', spindle, None, slide((0, 1, 0), 0, None, None))])

dialog = types.SimpleNamespace(showSave=lambda: 0, filename=out)
progress = types.SimpleNamespace(show=lambda *a: True, hide=lambda: True, wasCancelled=False)
ui = types.SimpleNamespace(messageBox=lambda text, title='': said.append(text), createFileDialog=lambda: dialog, createProgressDialog=lambda: progress)
app = types.SimpleNamespace(userInterface=ui, activeProduct=Fixed(rootComponent=root), preferences=Fixed(generalPreferences=Fixed(defaultModelingOrientation=1)))

core, fusion, adsk = types.ModuleType('adsk.core'), types.ModuleType('adsk.fusion'), types.ModuleType('adsk')
core.Application = Fixed(get=lambda: app)
core.DialogResults = Fixed(DialogOK=0)
core.DefaultModelingOrientations = Fixed(YUpModelingOrientation=1)
fusion.Design = fusion.SliderJointMotion = Fixed(cast=lambda x: x)
fusion.JointTypes = JT
fusion.TriangleMeshQualityOptions = Fixed(NormalQualityTriangleMesh=11)
adsk.core, adsk.fusion, adsk.doEvents = core, fusion, lambda: None
sys.modules.update({'adsk': adsk, 'adsk.core': core, 'adsk.fusion': fusion})

code = {'__name__': 'DatumCAMExport'}
with open(script, encoding='utf8') as f:
    exec(compile(f.read(), script, 'exec'), code)
code['run'](None)
print('\n'.join(said))
sys.exit(0 if os.path.exists(out) and not os.path.exists(out + '.part') else 1)
