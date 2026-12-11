"""Generates the .apkg test fixtures (legacy anki2, modern zstd anki21b, image occlusion). Run: python3 make-apkg.py
(`python3 make-apkg.py occlusion` regenerates only the occlusion fixture; needs no zstandard module.)"""
import sqlite3, zipfile, json, os, io, struct, zlib
try:
    import zstandard
except ImportError:  # only the legacy-format fixtures need no zstd
    zstandard = None

HERE = os.path.dirname(os.path.abspath(__file__))
PNG = bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010806000000') + b'\x1f\x15\xc4\x89' + bytes.fromhex('0000000d49444154789c6360f80f0000010101005a4d6e2a0000000049454e44ae426082')

def legacy(path):
    db_path = path + '.db'
    if os.path.exists(db_path): os.remove(db_path)
    con = sqlite3.connect(db_path)
    con.executescript('''
    CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
    CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
    CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
    ''')
    models = {
      '100': {'name': 'Basic (and reversed)', 'type': 0, 'flds': [{'name': 'Front', 'ord': 0}, {'name': 'Back', 'ord': 1}],
              'tmpls': [{'name': 'C1', 'ord': 0, 'qfmt': '{{Front}}', 'afmt': '{{FrontSide}}<hr id=answer>{{Back}}'},
                        {'name': 'C2', 'ord': 1, 'qfmt': '{{Back}}', 'afmt': '{{FrontSide}}<hr id=answer>{{Front}}'}]},
      '200': {'name': 'Cloze', 'type': 1, 'flds': [{'name': 'Text', 'ord': 0}, {'name': 'Extra', 'ord': 1}],
              'tmpls': [{'name': 'Cloze', 'ord': 0, 'qfmt': '{{cloze:Text}}', 'afmt': '{{cloze:Text}}<br>{{Extra}}'}]},
    }
    decks = {'1': {'name': 'Default'}, '10': {'name': 'Statistik::Grundlagen'}}
    con.execute('insert into col values (1,0,0,0,11,0,0,0,?,?,?,?,?)', ('{}', json.dumps(models), json.dumps(decks), '{}', '{}'))
    long_back = 'Lang ' * 2000  # forces overflow pages
    con.execute('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)', (1, 'g1', 100, 0, 0, '', 'Was ist $\\mu$?\x1fDer Erwartungswert <img src="dot.png">', 0, 0, 0, ''))
    con.execute('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)', (2, 'g2', 200, 0, 0, '', 'Die {{c1::Varianz}} misst die {{c2::Streuung::Begriff}}.\x1fExtra-Info', 0, 0, 0, ''))
    con.execute('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)', (3, 'g3', 100, 0, 0, '', 'Langer Text\x1f' + long_back, 0, 0, 0, ''))
    cid = 1000
    for nid, ords in ((1, (0, 1)), (2, (0, 1)), (3, (0,))):
        for o in ords:
            cid += 1
            con.execute('insert into cards values (?,?,?,?,0,0,0,0,?,0,0,0,0,0,0,0,0,"")', (cid, nid, 10, o, cid))
    con.commit(); con.close()
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.write(db_path, 'collection.anki2')
        z.writestr('media', json.dumps({'0': 'dot.png'}))
        z.writestr('0', PNG)
    os.remove(db_path)

def pb_varint(n):
    out = b''
    while True:
        b = n & 0x7f; n >>= 7
        if n: out += bytes([b | 0x80])
        else: return out + bytes([b])
def pb_str(field, s):
    data = s.encode() if isinstance(s, str) else s
    return pb_varint(field << 3 | 2) + pb_varint(len(data)) + data
def pb_int(field, v): return pb_varint(field << 3) + pb_varint(v)

def modern(path):
    db_path = path + '.db'
    if os.path.exists(db_path): os.remove(db_path)
    con = sqlite3.connect(db_path)
    con.executescript('''
    CREATE TABLE notetypes (id integer NOT NULL PRIMARY KEY, name text NOT NULL, mtime_secs integer NOT NULL, usn integer NOT NULL, config blob NOT NULL);
    CREATE TABLE fields (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL, config blob NOT NULL, PRIMARY KEY (ntid, ord)) without rowid;
    CREATE TABLE templates (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL, mtime_secs integer NOT NULL, usn integer NOT NULL, config blob NOT NULL, PRIMARY KEY (ntid, ord)) without rowid;
    CREATE TABLE decks (id integer PRIMARY KEY NOT NULL, name text NOT NULL, mtime_secs integer NOT NULL, usn integer NOT NULL, common blob NOT NULL, kind blob NOT NULL);
    CREATE TABLE notes (id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL, sfld integer NOT NULL, csum integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
    CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL, ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL, odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
    ''')
    con.execute('insert into notetypes values (5, "Basic", 0, 0, ?)', (pb_int(1, 0),))
    con.execute('insert into fields values (5, 0, "Vorne", x\'\')'); con.execute('insert into fields values (5, 1, "Hinten", x\'\')')
    con.execute('insert into templates values (5, 0, "Karte 1", 0, 0, ?)', (pb_str(1, '{{Vorne}}') + pb_str(2, '{{FrontSide}}<hr id="answer">{{Hinten}}'),))
    con.execute('insert into decks values (7, ?, 0, 0, x\'\', x\'\')', ('Numerik\x1fKapitel 1',))
    for i in range(1, 301):  # enough rows for interior pages
        con.execute('insert into notes values (?,?,5,0,0,"",?,0,0,0,"")', (i, f'g{i}', f'Frage {i} {"x" * 40}\x1fAntwort {i}'))
        con.execute('insert into cards values (?,?,7,0,0,0,0,0,?,0,0,0,0,0,0,0,0,"")', (5000 + i, i, i))
    con.commit(); con.close()
    raw = open(db_path, 'rb').read()
    os.remove(db_path)
    zc = zstandard.ZstdCompressor()
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_STORED) as z:
        z.writestr('collection.anki21b', zc.compress(raw))
        z.writestr('collection.anki2', b'')  # dummy legacy file as in real exports
        z.writestr('media', zc.compress(b''))

def png(w, h, shade=200):
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    raw = b''.join(b'\x00' + bytes([shade]) * w for _ in range(h))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 0, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')

def occlusion(path):
    """Anki native image occlusion (cloze note type with Occlusion/Image/Header/Back Extra/Comments) + the old add-on type."""
    db_path = path + '.db'
    if os.path.exists(db_path): os.remove(db_path)
    con = sqlite3.connect(db_path)
    con.executescript('''
    CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
    CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
    CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
    ''')
    models = {
      '300': {'name': 'Image Occlusion', 'type': 1,
              'flds': [{'name': n, 'ord': i} for i, n in enumerate(['Occlusion', 'Image', 'Header', 'Back Extra', 'Comments'])],
              'tmpls': [{'name': 'Cloze', 'ord': 0, 'qfmt': '{{cloze:Occlusion}}', 'afmt': '{{cloze:Occlusion}}<hr id=answer>{{Back Extra}}'}]},
      '400': {'name': 'Image Occlusion Enhanced', 'type': 0,
              'flds': [{'name': n, 'ord': i} for i, n in enumerate(['Header', 'Image', 'Question Mask', 'Footer', 'Remarks', 'Sources', 'Extra 1', 'Extra 2', 'Answer Mask', 'ID'])],
              'tmpls': [{'name': 'IO', 'ord': 0, 'qfmt': '{{Header}}{{Image}}{{Question Mask}}', 'afmt': '{{Header}}{{Image}}{{Answer Mask}}'}]},
    }
    decks = {'1': {'name': 'Default'}, '10': {'name': 'Anatomie::Herz'}}
    con.execute('insert into col values (1,0,0,0,11,0,0,0,?,?,?,?,?)', ('{}', json.dumps(models), json.dumps(decks), '{}', '{}'))
    occl = ('{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.1:oi=1}}'
            '{{c2::image-occlusion:ellipse:left=.5:top=.5:rx=.1:ry=.2:oi=1}}'
            '{{c2::image-occlusion:rect:left=.7:top=.1:width=.2:height=.2:oi=1}}'
            '{{c3::image-occlusion:polygon:points=.1,.6 .3,.6 .2,.9:oi=1}}')
    con.execute('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)', (1, 'o1', 300, 0, 0, '', '\x1f'.join([occl, '<img src="heart.png">', 'Herz', 'Merke: <b>Vorhof</b>', '']), 0, 0, 0, ''))
    con.execute('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)', (2, 'o2', 400, 0, 0, '', '\x1f'.join(['Alt', '<img src="heart.png">', '<img src="q.svg">', '', '', '', '', '', '<img src="a.svg">', 'id1']), 0, 0, 0, ''))
    con.execute('insert into notes values (?,?,?,?,?,?,?,?,?,?,?)', (3, 'o3', 300, 0, 0, '', '\x1f'.join(['{{c1::image-occlusion:rect:left=.2:top=.2:width=.2:height=.2:oi=0}}', '<img src="missing.png">', '', '', '']), 0, 0, 0, ''))
    cid = 2000
    for nid, ords, did in ((1, (0, 1, 2), 10), (2, (0,), 10), (3, (0,), 10)):
        for o in ords:
            cid += 1
            con.execute('insert into cards values (?,?,?,?,0,0,0,0,?,0,0,0,0,0,0,0,0,"")', (cid, nid, did, o, cid))
    con.commit(); con.close()
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.write(db_path, 'collection.anki2')
        z.writestr('media', json.dumps({'0': 'heart.png'}))
        z.writestr('0', png(200, 100))
    os.remove(db_path)

if __name__ == '__main__':
    import sys
    if 'occlusion' in sys.argv[1:]:
        occlusion(os.path.join(HERE, 'occlusion.apkg'))
    else:
        legacy(os.path.join(HERE, 'legacy.apkg'))
        modern(os.path.join(HERE, 'modern.apkg'))
        occlusion(os.path.join(HERE, 'occlusion.apkg'))
    print('ok')
