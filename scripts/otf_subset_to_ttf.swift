import Foundation
import CoreText
import CoreGraphics

let srcPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "source.otf"
let dstPath = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "SFUI.ttf"
let targetUPM: Int = 2048

// Load source font at native point size = targetUPM so path coords are directly in targetUPM units!
guard let descs = CTFontManagerCreateFontDescriptorsFromURL(URL(fileURLWithPath: srcPath) as CFURL) as? [CTFontDescriptor],
      let fontDesc = descs.first else {
    print("Failed to load source font"); exit(1)
}
let srcFont = CTFontCreateWithFontDescriptor(fontDesc, CGFloat(targetUPM), nil)
let srcUPM = CTFontGetUnitsPerEm(srcFont)
print("Loaded source font: \(CTFontCopyPostScriptName(srcFont)), srcUPM=\(srcUPM), scaling directly to targetUPM=\(targetUPM)")

// Gather target Unicode codepoints: ASCII + Latin-1 + common UI symbols/punctuation
var cpSet = Set<UInt32>()
for c in 0x0020...0x007E { cpSet.insert(UInt32(c)) }
for c in 0x00A0...0x00FF { cpSet.insert(UInt32(c)) }
let extraChars = "–—‘’‚“”„•…·†‡‰‹›€™−×÷±≈≠≤≥∞√°′″℃℉¥€£¢₹₩←→↑↓↔✓✗★☆♡♥●○■□▲△"
for scalar in extraChars.unicodeScalars {
    cpSet.insert(scalar.value)
}

// Keep only BMP codepoints present in source font
var charPairs: [(cp: UInt16, srcGlyph: CGGlyph)] = []
for cp in cpSet.sorted() where cp <= 0xFFFF {
    var u = UniChar(cp)
    var g: CGGlyph = 0
    if CTFontGetGlyphsForCharacters(srcFont, &u, &g, 1), g != 0 {
        charPairs.append((UInt16(cp), g))
    }
}
print("Kept \(charPairs.count) Unicode chars present in source font")

// Build unique glyph list (gid 0 = .notdef)
struct TTPoint {
    var x: Int
    var y: Int
    var onCurve: Bool
}
struct GlyphData {
    var contours: [[TTPoint]]
    var advanceWidth: UInt16
    var lsb: Int16
}

// Cubic to quadratic recursive subdivision (flatness/error tolerance in font units)
func cubicToQuads(p0: CGPoint, p1: CGPoint, p2: CGPoint, p3: CGPoint, tol: CGFloat = 0.75, depth: Int = 0) -> [(ctrl: CGPoint, end: CGPoint)] {
    // Check max error of approximating cubic by single quadratic:
    // Midpoint error = |(p0 - 3p1 + 3p2 - p3)| / 8
    // Best single quadratic control point c = (3p1 - p0 + 3p2 - p3) / 4
    let errX = abs(p0.x - 3*p1.x + 3*p2.x - p3.x) / 8.0
    let errY = abs(p0.y - 3*p1.y + 3*p2.y - p3.y) / 8.0
    let err = hypot(errX, errY)
    if err <= tol || depth >= 6 {
        let c = CGPoint(x: (3*p1.x - p0.x + 3*p2.x - p3.x) / 4.0,
                        y: (3*p1.y - p0.y + 3*p2.y - p3.y) / 4.0)
        return [(c, p3)]
    }
    // De Casteljau split at t = 0.5
    func mid(_ a: CGPoint, _ b: CGPoint) -> CGPoint { CGPoint(x: (a.x + b.x)/2, y: (a.y + b.y)/2) }
    let p01 = mid(p0, p1)
    let p12 = mid(p1, p2)
    let p23 = mid(p2, p3)
    let p012 = mid(p01, p12)
    let p123 = mid(p12, p23)
    let p0123 = mid(p012, p123)
    return cubicToQuads(p0: p0, p1: p01, p2: p012, p3: p0123, tol: tol, depth: depth + 1)
         + cubicToQuads(p0: p0123, p1: p123, p2: p23, p3: p3, tol: tol, depth: depth + 1)
}

func extractContours(path: CGPath) -> [[TTPoint]] {
    var contours: [[TTPoint]] = []
    var current: [TTPoint] = []
    var curPt = CGPoint.zero
    var startPt = CGPoint.zero

    func r(_ v: CGFloat) -> Int { Int(v.rounded()) }

    path.applyWithBlock { elemPtr in
        let elem = elemPtr.pointee
        switch elem.type {
        case .moveToPoint:
            if !current.isEmpty { contours.append(current); current = [] }
            let p = elem.points[0]
            current.append(TTPoint(x: r(p.x), y: r(p.y), onCurve: true))
            curPt = p; startPt = p
        case .addLineToPoint:
            let p = elem.points[0]
            if let last = current.last, last.onCurve, last.x == r(p.x), last.y == r(p.y) {
                // skip duplicate point
            } else {
                current.append(TTPoint(x: r(p.x), y: r(p.y), onCurve: true))
            }
            curPt = p
        case .addQuadCurveToPoint:
            let c = elem.points[0], p = elem.points[1]
            current.append(TTPoint(x: r(c.x), y: r(c.y), onCurve: false))
            current.append(TTPoint(x: r(p.x), y: r(p.y), onCurve: true))
            curPt = p
        case .addCurveToPoint:
            let c1 = elem.points[0], c2 = elem.points[1], p = elem.points[2]
            let quads = cubicToQuads(p0: curPt, p1: c1, p2: c2, p3: p)
            for q in quads {
                current.append(TTPoint(x: r(q.ctrl.x), y: r(q.ctrl.y), onCurve: false))
                current.append(TTPoint(x: r(q.end.x), y: r(q.end.y), onCurve: true))
            }
            curPt = p
        case .closeSubpath:
            if current.count > 1, let first = current.first, let last = current.last,
               first.onCurve, last.onCurve, first.x == last.x, first.y == last.y {
                current.removeLast()
            }
            if !current.isEmpty { contours.append(current); current = [] }
            curPt = startPt
        @unknown default:
            break
        }
    }
    if !current.isEmpty { contours.append(current) }
    // Reverse contour winding? CFF (PostScript) uses CCW outer contours; TrueType glyf expects CW outer contours!
    // Reversing each contour flips CCW <-> CW cleanly so filled regions render identically across all rasterizers!
    return contours.compactMap { pts in
        pts.count >= 3 ? pts.reversed() : nil
    }
}

// Build glyphs array
var glyphs: [GlyphData] = []
// gid 0: .notdef (empty box)
let ndW = Int((Double(targetUPM) * 0.5).rounded())
let ndAsc = Int(CTFontGetAscent(srcFont).rounded())
glyphs.append(GlyphData(contours: [
    [TTPoint(x: 100, y: 0, onCurve: true), TTPoint(x: 100, y: ndAsc, onCurve: true), TTPoint(x: ndW-100, y: ndAsc, onCurve: true), TTPoint(x: ndW-100, y: 0, onCurve: true)],
    [TTPoint(x: 180, y: 80, onCurve: true), TTPoint(x: ndW-180, y: 80, onCurve: true), TTPoint(x: ndW-180, y: ndAsc-80, onCurve: true), TTPoint(x: 180, y: ndAsc-80, onCurve: true)],
], advanceWidth: UInt16(ndW), lsb: 100))

var srcGlyphToNewGid: [CGGlyph: UInt16] = [:]
var cmapEntries: [(cp: UInt16, gid: UInt16)] = []

for (cp, sg) in charPairs {
    if let existing = srcGlyphToNewGid[sg] {
        cmapEntries.append((cp, existing))
        continue
    }
    var g = sg
    var adv = CGSize.zero
    CTFontGetAdvancesForGlyphs(srcFont, .horizontal, &g, &adv, 1)
    let aw = UInt16(max(0, min(65535, Int(adv.width.rounded()))))
    var contours: [[TTPoint]] = []
    if let cgPath = CTFontCreatePathForGlyph(srcFont, sg, nil) {
        contours = extractContours(path: cgPath)
    }
    var lsb: Int16 = 0
    if let firstPt = contours.first?.first {
        var mn = firstPt.x
        for c in contours { for p in c { mn = min(mn, p.x) } }
        lsb = Int16(max(-32768, min(32767, mn)))
    }
    let newGid = UInt16(glyphs.count)
    glyphs.append(GlyphData(contours: contours, advanceWidth: aw, lsb: lsb))
    srcGlyphToNewGid[sg] = newGid
    cmapEntries.append((cp, newGid))
}
print("Built \(glyphs.count) TrueType glyphs (including .notdef)")

// Binary writing helpers
final class BinWriter {
    var data = Data()
    func u8(_ v: UInt8) { data.append(v) }
    func u16(_ v: UInt16) { var be = v.bigEndian; withUnsafeBytes(of: &be) { data.append(contentsOf: $0) } }
    func i16(_ v: Int16) { u16(UInt16(bitPattern: v)) }
    func u32(_ v: UInt32) { var be = v.bigEndian; withUnsafeBytes(of: &be) { data.append(contentsOf: $0) } }
    func i32(_ v: Int32) { u32(UInt32(bitPattern: v)) }
    func bytes(_ b: Data) { data.append(b) }
    func ascii(_ s: String) { data.append(s.data(using: .ascii)!) }
    func pad4() { while data.count % 4 != 0 { data.append(0) } }
}

func checksum(_ d: Data) -> UInt32 {
    var buf = d
    while buf.count % 4 != 0 { buf.append(0) }
    var sum: UInt32 = 0
    buf.withUnsafeBytes { raw in
        let ptr = raw.bindMemory(to: UInt32.self)
        for w in ptr {
            sum = sum &+ UInt32(bigEndian: w)
        }
    }
    return sum
}

// Encode glyf & loca (long format 1)
let glyfW = BinWriter()
let locaW = BinWriter()
var gxMin = 32767, gyMin = 32767, gxMax = -32768, gyMax = -32768
var advMax: UInt16 = 0, minLSB = 32767, minRSB = 32767, xMaxExt = -32768

for gd in glyphs {
    locaW.u32(UInt32(glyfW.data.count))
    if gd.contours.isEmpty {
        continue
    }
    var allPts: [TTPoint] = []
    var endPts: [UInt16] = []
    for c in gd.contours {
        allPts.append(contentsOf: c)
        endPts.append(UInt16(allPts.count - 1))
    }
    let xMin = allPts.map(\.x).min()!, xMax = allPts.map(\.x).max()!
    let yMin = allPts.map(\.y).min()!, yMax = allPts.map(\.y).max()!
    gxMin = min(gxMin, xMin); gyMin = min(gyMin, yMin)
    gxMax = max(gxMax, xMax); gyMax = max(gyMax, yMax)
    advMax = max(advMax, gd.advanceWidth)
    minLSB = min(minLSB, xMin)
    let gw = xMax - xMin
    minRSB = min(minRSB, Int(gd.advanceWidth) - xMin - gw)
    xMaxExt = max(xMaxExt, xMin + gw)

    glyfW.i16(Int16(gd.contours.count))
    glyfW.i16(Int16(xMin)); glyfW.i16(Int16(yMin))
    glyfW.i16(Int16(xMax)); glyfW.i16(Int16(yMax))
    for ep in endPts { glyfW.u16(ep) }
    glyfW.u16(0) // instructionLength = 0

    var flags = Data(), xBytes = Data(), yBytes = Data()
    var px = 0, py = 0
    for pt in allPts {
        let dx = pt.x - px, dy = pt.y - py
        px = pt.x; py = pt.y
        var fl: UInt8 = pt.onCurve ? 0x01 : 0x00
        if dx == 0 { fl |= 0x10 }
        else if -255 <= dx && dx <= 255 {
            fl |= 0x02 | (dx > 0 ? 0x10 : 0)
            xBytes.append(UInt8(abs(dx)))
        } else {
            var be = Int16(dx).bigEndian
            withUnsafeBytes(of: &be) { xBytes.append(contentsOf: $0) }
        }
        if dy == 0 { fl |= 0x20 }
        else if -255 <= dy && dy <= 255 {
            fl |= 0x04 | (dy > 0 ? 0x20 : 0)
            yBytes.append(UInt8(abs(dy)))
        } else {
            var be = Int16(dy).bigEndian
            withUnsafeBytes(of: &be) { yBytes.append(contentsOf: $0) }
        }
        flags.append(fl)
    }
    glyfW.bytes(flags); glyfW.bytes(xBytes); glyfW.bytes(yBytes)
    glyfW.pad4()
}
locaW.u32(UInt32(glyfW.data.count))

// hmtx
let hmtxW = BinWriter()
for gd in glyphs {
    hmtxW.u16(gd.advanceWidth)
    hmtxW.i16(gd.lsb)
}

// Metrics scaled to targetUPM
let asc = Int16(CTFontGetAscent(srcFont).rounded())
let desc = Int16(-CTFontGetDescent(srcFont).rounded())
let lg = Int16(CTFontGetLeading(srcFont).rounded())
let xH = Int16(CTFontGetXHeight(srcFont).rounded())
let capH = Int16(CTFontGetCapHeight(srcFont).rounded())

// hhea
let hheaW = BinWriter()
hheaW.u32(0x00010000)
hheaW.i16(asc); hheaW.i16(desc); hheaW.i16(lg)
hheaW.u16(advMax)
hheaW.i16(Int16(minLSB)); hheaW.i16(Int16(minRSB)); hheaW.i16(Int16(xMaxExt))
hheaW.i16(1); hheaW.i16(0); hheaW.i16(0) // caretSlopeRise, Run, Offset
hheaW.i16(0); hheaW.i16(0); hheaW.i16(0); hheaW.i16(0) // reserved
hheaW.i16(0) // metricDataFormat
hheaW.u16(UInt16(glyphs.count))

// maxp v1.0
let maxpW = BinWriter()
maxpW.u32(0x00010000)
maxpW.u16(UInt16(glyphs.count))
let maxPts = glyphs.map { $0.contours.reduce(0) { $0 + $1.count } }.max() ?? 0
let maxCnts = glyphs.map { $0.contours.count }.max() ?? 0
maxpW.u16(UInt16(maxPts)); maxpW.u16(UInt16(maxCnts))
maxpW.u16(0); maxpW.u16(0) // composite
maxpW.u16(2); maxpW.u16(0); maxpW.u16(0); maxpW.u16(0); maxpW.u16(0); maxpW.u16(0); maxpW.u16(0); maxpW.u16(0); maxpW.u16(0)

// head
let headW = BinWriter()
headW.u32(0x00010000) // major/minor
headW.u32(0x00010000) // fontRevision
headW.u32(0)          // checkSumAdjustment placeholder
headW.u32(0x5F0F3CF5) // magicNumber
headW.u16(0x000B)     // flags
headW.u16(UInt16(targetUPM))
headW.u32(0); headW.u32(0xE4000000) // created
headW.u32(0); headW.u32(0xE4000000) // modified
headW.i16(Int16(gxMin)); headW.i16(Int16(gyMin))
headW.i16(Int16(gxMax)); headW.i16(Int16(gyMax))
headW.u16(0) // macStyle
headW.u16(8) // lowestRecPPEM
headW.i16(2) // fontDirectionHint
headW.i16(1) // indexToLocFormat = 1 (long)
headW.i16(0) // glyphDataFormat

// post v3.0
let postW = BinWriter()
postW.u32(0x00030000)
postW.i32(0) // italicAngle
postW.i16(Int16(CTFontGetUnderlinePosition(srcFont).rounded()))
postW.i16(Int16(max(1, Int(CTFontGetUnderlineThickness(srcFont).rounded()))))
postW.u32(0); postW.u32(0); postW.u32(0); postW.u32(0); postW.u32(0)

// OS/2 v4
let os2W = BinWriter()
os2W.u16(4) // version
let avgW = glyphs.dropFirst().map { Int($0.advanceWidth) }.reduce(0, +) / max(1, glyphs.count - 1)
os2W.i16(Int16(avgW))
os2W.u16(400) // weightClass
os2W.u16(5)   // widthClass
os2W.u16(0)   // fsType
// subscript/superscript/strikeout (10 i16)
os2W.i16(Int16(Double(targetUPM)*0.65)); os2W.i16(Int16(Double(targetUPM)*0.6)); os2W.i16(0); os2W.i16(Int16(Double(targetUPM)*0.075))
os2W.i16(Int16(Double(targetUPM)*0.65)); os2W.i16(Int16(Double(targetUPM)*0.6)); os2W.i16(0); os2W.i16(Int16(Double(targetUPM)*0.35))
os2W.i16(Int16(Double(targetUPM)*0.05)); os2W.i16(Int16(Double(xH)*0.5))
os2W.i16(0) // sFamilyClass
for _ in 0..<10 { os2W.u8(0) } // panose
os2W.u32(0x00000003); os2W.u32(0); os2W.u32(0); os2W.u32(0) // ulUnicodeRange
os2W.ascii("GSR2") // achVendID
os2W.u16(0x00C0) // fsSelection (REGULAR | USE_TYPO_METRICS)
os2W.u16(cmapEntries.first?.cp ?? 0x0020)
os2W.u16(cmapEntries.last?.cp ?? 0x007E)
os2W.i16(asc); os2W.i16(desc); os2W.i16(lg)
os2W.u16(UInt16(max(0, gyMax)))
os2W.u16(UInt16(max(0, -gyMin)))
os2W.u32(0x00000001); os2W.u32(0) // ulCodePageRange
os2W.i16(xH); os2W.i16(capH)
os2W.u16(0); os2W.u16(0x0020); os2W.u16(0)

// cmap format 4 (contiguous segments)
cmapEntries.sort { $0.cp < $1.cp }
var segs: [(start: UInt16, end: UInt16, gids: [UInt16])] = []
for e in cmapEntries {
    if let last = segs.last, e.cp == last.end + 1 {
        segs[segs.count - 1].end = e.cp
        segs[segs.count - 1].gids.append(e.gid)
    } else {
        segs.append((e.cp, e.cp, [e.gid]))
    }
}
segs.append((0xFFFF, 0xFFFF, [0]))

let segCount = segs.count
var endCodes: [UInt16] = [], startCodes: [UInt16] = [], idDeltas: [Int16] = [], idRangeOffsets: [UInt16] = []
var glyphIdArray: [UInt16] = []
for (idx, s) in segs.enumerated() {
    startCodes.append(s.start)
    endCodes.append(s.end)
    if s.start == 0xFFFF {
        idDeltas.append(1); idRangeOffsets.append(0)
    } else if s.gids.count == 1 {
        idDeltas.append(Int16(truncatingIfNeeded: Int(s.gids[0]) - Int(s.start)))
        idRangeOffsets.append(0)
    } else {
        // Check if strictly sequential
        var seq = true
        for k in 1..<s.gids.count { if s.gids[k] != s.gids[0] + UInt16(k) { seq = false; break } }
        if seq {
            idDeltas.append(Int16(truncatingIfNeeded: Int(s.gids[0]) - Int(s.start)))
            idRangeOffsets.append(0)
        } else {
            idDeltas.append(0)
            let ro = UInt16((segCount - idx) * 2 + glyphIdArray.count * 2)
            idRangeOffsets.append(ro)
            glyphIdArray.append(contentsOf: s.gids)
        }
    }
}
let fmt4W = BinWriter()
fmt4W.u16(4)
let fmt4Len = UInt16(16 + segCount * 8 + glyphIdArray.count * 2)
fmt4W.u16(fmt4Len)
fmt4W.u16(0) // language
fmt4W.u16(UInt16(segCount * 2))
var sp = 1, es = 0
while sp * 2 <= segCount { sp *= 2; es += 1 }
fmt4W.u16(UInt16(sp * 2)); fmt4W.u16(UInt16(es)); fmt4W.u16(UInt16(segCount * 2 - sp * 2))
for v in endCodes { fmt4W.u16(v) }
fmt4W.u16(0) // reservedPad
for v in startCodes { fmt4W.u16(v) }
for v in idDeltas { fmt4W.i16(v) }
for v in idRangeOffsets { fmt4W.u16(v) }
for v in glyphIdArray { fmt4W.u16(v) }

let cmapW = BinWriter()
cmapW.u16(0); cmapW.u16(2) // 2 encoding records sharing subtable
cmapW.u16(0); cmapW.u16(3); cmapW.u32(20) // Unicode BMP
cmapW.u16(3); cmapW.u16(1); cmapW.u32(20) // Windows Unicode BMP
cmapW.bytes(fmt4W.data)

// name table (clean SFUI naming matching GenSenRounded2TW-R Latin subset)
let namePairs: [(UInt16, String)] = [
    (1, "GenSenRounded2 TW R Latin"),
    (2, "Regular"),
    (3, "GenSenRounded2TW-R-Latin-SFUI"),
    (4, "GenSenRounded2 TW R Latin"),
    (5, "Version 2.100"),
    (6, "GenSenRounded2TW-R-Latin"),
    (16, "GenSenRounded2 TW R Latin"),
    (17, "Regular"),
]
let nameW = BinWriter()
var strBuf = Data()
var recs: [(nid: UInt16, off: UInt16, len: UInt16)] = []
for (nid, str) in namePairs {
    let encoded = str.data(using: .utf16BigEndian)!
    recs.append((nid, UInt16(strBuf.count), UInt16(encoded.count)))
    strBuf.append(encoded)
}
nameW.u16(0); nameW.u16(UInt16(recs.count)); nameW.u16(UInt16(6 + recs.count * 12))
for r in recs {
    nameW.u16(3); nameW.u16(1); nameW.u16(0x0409); nameW.u16(r.nid); nameW.u16(r.len); nameW.u16(r.off)
}
nameW.bytes(strBuf)

// Assemble TTF
let tables: [(String, Data)] = [
    ("OS/2", os2W.data),
    ("cmap", cmapW.data),
    ("glyf", glyfW.data),
    ("head", headW.data),
    ("hhea", hheaW.data),
    ("hmtx", hmtxW.data),
    ("loca", locaW.data),
    ("maxp", maxpW.data),
    ("name", nameW.data),
    ("post", postW.data),
].sorted { $0.0 < $1.0 }

let numT = tables.count
var tSp = 1, tEs = 0
while tSp * 2 <= numT { tSp *= 2; tEs += 1 }
let sr = UInt16(tSp * 16)
let rs = UInt16(numT * 16 - Int(sr))

let outW = BinWriter()
outW.u32(0x00010000)
outW.u16(UInt16(numT)); outW.u16(sr); outW.u16(UInt16(tEs)); outW.u16(rs)

var curOff = 12 + numT * 16
var dirEntries: [(String, UInt32, UInt32, UInt32)] = []
var body = Data()
var headOff = 0
for (tag, td) in tables {
    let cs = checksum(td)
    if tag == "head" { headOff = curOff }
    dirEntries.append((tag, cs, UInt32(curOff), UInt32(td.count)))
    body.append(td)
    while body.count % 4 != 0 { body.append(0) }
    curOff = 12 + numT * 16 + body.count
}
for (tag, cs, off, len) in dirEntries {
    outW.ascii(tag); outW.u32(cs); outW.u32(off); outW.u32(len)
}
outW.bytes(body)

// Set head.checkSumAdjustment
let adj = 0xB1B0AFBA &- checksum(outW.data)
var adjBE = adj.bigEndian
withUnsafeBytes(of: &adjBE) { bytes in
    outW.data.replaceSubrange((headOff + 8)..<(headOff + 12), with: bytes)
}

try outW.data.write(to: URL(fileURLWithPath: dstPath))
print("Wrote \(dstPath): \(outW.data.count) bytes (\(String(format: "%.1f", Double(outW.data.count)/1024.0)) KB)")
