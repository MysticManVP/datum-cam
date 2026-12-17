# Export to Datum CAM
#
# Saves the open design as one .datummachine file for Datum CAM's Add Machine wizard:
# the shapes, the part tree with its names, and the sliding joints with their limits.
#
# READ ONLY: this script never sets a property, moves a joint, adds or deletes anything, or saves the design.
# The only thing it writes is the file you choose. (test/fusionscript.test.mjs checks this.)

import array
import json
import os
import traceback
import zipfile

import adsk.core
import adsk.fusion

CM = 10.0  # Fusion's API works in centimetres, Datum CAM in millimetres


def box_gap(low, high, box):
    """How far a mesh's corners are from a body's box (both cm)."""
    a, b = box.minPoint, box.maxPoint
    return sum(abs(p - q) for p, q in zip(low + high, (a.x, a.y, a.z, b.x, b.y, b.z)))


def corners(p):
    return ([min(p[k::3]) for k in range(3)], [max(p[k::3]) for k in range(3)])


def moved(p, m, with_offset):
    """Applies a Matrix3D (16 numbers, row by row) to a flat list of x, y, z values."""
    out = [0.0] * len(p)
    ox, oy, oz = (m[3], m[7], m[11]) if with_offset else (0.0, 0.0, 0.0)
    for i in range(0, len(p), 3):
        x, y, z = p[i], p[i + 1], p[i + 2]
        out[i] = m[0] * x + m[1] * y + m[2] * z + ox
        out[i + 1] = m[4] * x + m[5] * y + m[6] * z + oy
        out[i + 2] = m[8] * x + m[9] * y + m[10] * z + oz
    return out


def body_mesh(body, occurrence):
    """Triangles of a body in the position it has in the whole design, or None."""
    mesh = body.meshManager.displayMeshes.bestMesh
    if not mesh or not mesh.triangleCount:
        calculator = body.meshManager.createMeshCalculator()
        calculator.setQuality(adsk.fusion.TriangleMeshQualityOptions.NormalQualityTriangleMesh)
        mesh = calculator.calculate()
    if not mesh or not mesh.triangleCount:
        return None
    points, normals = list(mesh.nodeCoordinatesAsFloat), list(mesh.normalVectorsAsFloat)
    if occurrence:
        # A part inside an assembly can come back in its own position or in the design's. The body's box
        # is always in the design's, so use whichever of the two fits it.
        m = occurrence.transform2.asArray()
        placed = moved(points, m, True)
        if box_gap(*corners(placed), body.boundingBox) < box_gap(*corners(points), body.boundingBox):
            points, normals = placed, moved(normals, m, False)
    return points, normals, list(mesh.nodeIndices)


def read_design(design, up, progress):
    root = design.rootComponent
    nodes = [{'name': root.name, 'parent': -1}]
    index = {}      # full path of an occurrence -> position in nodes
    work = []       # (node, body, occurrence)
    grounded = []

    for body in root.bRepBodies:
        work.append((0, body, None))

    def walk(occurrences, parent):
        for occ in occurrences:
            i = len(nodes)
            nodes.append({'name': occ.name, 'parent': parent})
            index[occ.fullPathName] = i
            if occ.isGrounded:
                grounded.append(i)
            for body in occ.bRepBodies:
                work.append((i, body, occ))
            walk(occ.childOccurrences, i)

    walk(root.occurrences, 0)
    if not work:
        raise ValueError('This design has no solid bodies to export.')

    blob, meshes, failed = bytearray(), [], []
    progress.maximumValue = len(work)
    for n, (node, body, occ) in enumerate(work):
        if progress.wasCancelled:
            return None
        progress.progressValue = n
        try:
            mesh = body_mesh(body, occ)
        except Exception:
            mesh = None
        if not mesh:
            failed.append(body.name)
            continue
        points, normals, triangles = mesh
        entry = {'node': node, 'name': body.name, 'nv': len(points) // 3, 'nt': len(triangles) // 3}
        entry['pos'] = len(blob)
        blob += array.array('f', [v * CM for v in points]).tobytes()
        if len(normals) == len(points):
            entry['nor'] = len(blob)
            blob += array.array('f', normals).tobytes()
        entry['idx'] = len(blob)
        blob += array.array('i', triangles).tobytes()
        meshes.append(entry)
        if n % 10 == 0:
            adsk.doEvents()

    def node_of(occ, joint=None):
        # no occurrence means the joint is to the assembly it belongs to
        occ = occ or getattr(joint, 'assemblyContext', None)
        return index.get(occ.fullPathName, -1) if occ else 0

    joints, skipped = [], []
    for joint in list(root.allJoints) + list(root.allAsBuiltJoints):
        try:
            if joint.isSuppressed:
                continue
            motion = joint.jointMotion
            if not motion or motion.jointType != adsk.fusion.JointTypes.SliderJointType:
                continue
            motion = adsk.fusion.SliderJointMotion.cast(motion)
            limits, d = motion.slideLimits, motion.slideDirectionVector
            joints.append({
                'kind': 'slider', 'name': joint.name,
                'one': node_of(joint.occurrenceOne, joint), 'two': node_of(joint.occurrenceTwo, joint),
                'dir': [d.x, d.y, d.z], 'value': motion.slideValue * CM,
                'min': limits.minimumValue * CM if limits.isMinimumValueEnabled else None,
                'max': limits.maximumValue * CM if limits.isMaximumValueEnabled else None,
            })
        except Exception:
            skipped.append(getattr(joint, 'name', 'a joint'))

    rigid = []
    for group in root.allRigidGroups:
        try:
            if not group.isSuppressed:
                rigid.append([node_of(o) for o in group.occurrences])
        except Exception:
            pass
    for joint in list(root.allJoints) + list(root.allAsBuiltJoints):
        try:
            if not joint.isSuppressed and joint.jointMotion.jointType == adsk.fusion.JointTypes.RigidJointType:
                rigid.append([node_of(joint.occurrenceOne, joint), node_of(joint.occurrenceTwo, joint)])
        except Exception:
            pass

    data = {
        'format': 'datum-machine', 'version': 1, 'name': root.name, 'up': up,
        'nodes': nodes, 'meshes': meshes, 'joints': joints, 'rigid': rigid, 'grounded': grounded,
    }
    return data, bytes(blob), failed, skipped


def run(context):
    app = adsk.core.Application.get()
    ui = app.userInterface
    progress = None
    try:
        design = adsk.fusion.Design.cast(app.activeProduct)
        if not design:
            ui.messageBox('Open your machine in the Design workspace first, then run this again.', 'Export to Datum CAM')
            return
        dialog = ui.createFileDialog()
        dialog.title = 'Save your machine for Datum CAM'
        dialog.filter = 'Datum CAM machine (*.datummachine)'
        safe = ''.join(c if c.isalnum() or c in ' -_()' else '_' for c in design.rootComponent.name).strip()
        dialog.initialFilename = (safe or 'My machine') + '.datummachine'
        if dialog.showSave() != adsk.core.DialogResults.DialogOK:
            return
        target = dialog.filename

        orientation = app.preferences.generalPreferences.defaultModelingOrientation
        up = 'Y' if orientation == adsk.core.DefaultModelingOrientations.YUpModelingOrientation else 'Z'

        progress = ui.createProgressDialog()
        progress.isCancelButtonShown = True
        progress.show('Export to Datum CAM', 'Reading part %v of %m', 0, 1, 0)
        result = read_design(design, up, progress)
        progress.hide()
        if not result:
            return
        data, blob, failed, skipped = result

        # write next to the target first, so a failed export never leaves half a file
        partial = target + '.part'
        with zipfile.ZipFile(partial, 'w', zipfile.ZIP_DEFLATED, compresslevel=4) as z:
            z.writestr('machine.json', json.dumps(data))
            z.writestr('shapes.bin', blob)
        os.replace(partial, target)

        lines = ['Saved %d parts and %d sliding joint(s).' % (len(data['meshes']), len(data['joints']))]
        for j in data['joints']:
            if j['min'] is None or j['max'] is None:
                lines.append('- %s: no limits set, Datum CAM will ask you' % j['name'])
            else:
                lines.append('- %s: %.1f mm of travel' % (j['name'], j['max'] - j['min']))
        if failed:
            lines.append('%d part(s) could not be read and were left out.' % len(failed))
        if skipped:
            lines.append('Joints that could not be read: ' + ', '.join(skipped))
        lines += ['', 'In Datum CAM, open Machine > Add my machine and drop in:', target]
        ui.messageBox('\n'.join(lines), 'Export to Datum CAM')
    except Exception:
        if progress:
            progress.hide()
        ui.messageBox('The export did not work. Your design was not changed.\n\n' + traceback.format_exc(), 'Export to Datum CAM')
