import numpy as np, wave, sys
SR=44100; rng=np.random.default_rng(3)
def env(n,a=0.002,dec=0.05):
    t=np.arange(n)/SR; return np.minimum(1,t/a)*np.exp(-t/dec)
def hp(x,k=0.95):
    y=np.zeros_like(x)
    for i in range(1,len(x)): y[i]=k*(y[i-1]+x[i]-x[i-1])
    return y
def note(f,dur=0.35,bright=0.4):
    m=int(SR*dur); t=np.arange(m)/SR
    return (np.sin(2*np.pi*f*t)+bright*np.sin(4*np.pi*f*t)+0.15*np.sin(6*np.pi*f*t))*env(m,0.004,dur/3)
def bell(f,dur=0.9):
    m=int(SR*dur); t=np.arange(m)/SR
    return (np.sin(2*np.pi*f*t)+0.5*np.sin(2*np.pi*f*2.76*t)*np.exp(-t/0.15)+0.3*np.sin(2*np.pi*f*5.4*t)*np.exp(-t/0.06))*env(m,0.002,0.35)
def kick(g=1):
    m=int(SR*0.18); t=np.arange(m)/SR; return np.sin(2*np.pi*(50+110*np.exp(-t/0.03))*t)*np.exp(-t/0.1)*g
def noise(d,dec,k=0.9): m=int(SR*d); return hp(rng.standard_normal(m),k)*env(m,0.001,dec)
def pop(f0=500):
    m=int(SR*0.12); t=np.arange(m)/SR; f=f0+1400*t/0.12
    return np.sin(2*np.pi*np.cumsum(f)/SR)*env(m,0.002,0.04)
class Mix:
    def __init__(s,D): s.N=int(SR*D); s.L=np.zeros(s.N)
    def add(s,sig,t,g=1.0):
        i=int(t*SR); j=min(s.N,i+len(sig))
        if j>i: s.L[i:j]+=sig[:j-i]*g
    def save(s,fn):
        L=s.L*np.minimum(1,(s.N-np.arange(s.N))/(SR*0.6)); L=L/np.max(np.abs(L))*0.9
        w=wave.open(fn,'w'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((L*32767).astype(np.int16).tobytes()); w.close()
which=sys.argv[1]
if which=='pinata':
    M=Mix(9.0); beat=0.42
    bass=[196,293.7,261.6,293.7]; mel=[392,440,493.9,523.3,493.9,440,392,329.6]
    for k in range(int(9/beat)):
        t=k*beat
        M.add(note(bass[(k//2)%4]/2,0.3),t,0.22 if k%2==0 else 0)
        M.add(note(bass[(k//2)%4],0.2,0.2),t+beat/2,0.12)
        M.add(noise(0.04,0.012),t+beat/2,0.08)
        if k%2==0: M.add(note(mel[(k//2)%8]*2,0.25),t,0.09)
    for g in [1.2,2.2,3.2]: M.add(kick(),g,0.9); M.add(noise(0.12,0.03,0.6),g,0.35)
    M.add(kick(),3.4,1.0); M.add(noise(0.6,0.15,0.5),3.4,0.7)
    for i in range(12): M.add(pop(380+(i*67)%500),3.5+i*0.07+rng.uniform(0,0.03),0.25)
    for i,f in enumerate([523.25,659.25,783.99,1046.5]): M.add(note(f,0.5),6.2+i*0.11,0.35)
    M.save('pin.wav')
else:
    M=Mix(11.0)
    pad=[220,261.6,329.6]
    for k in range(0,8):
        m=int(SR*1.2); t=np.arange(m)/SR; s=sum(np.sin(2*np.pi*f*t) for f in pad)*np.sin(np.pi*t/1.2)**2
        M.add(s,k*1.0,0.05)
    scale=[523.25,587.3,659.25,698.5,783.99,880,987.8,1046.5,1174.7,1318.5,1396.9,1568]
    for i in range(12):
        M.add(bell(scale[i]),0.8+i*0.55,0.3); M.add(noise(0.02,0.004),0.8+i*0.55,0.05)
    for fi in range(5):
        t0=8.2+fi*0.35; M.add(kick(),t0,0.7)
        for c in range(14): M.add(noise(0.03,0.01),t0+0.15+rng.uniform(0,0.7),0.12)
    for i,f in enumerate([523.25,659.25,783.99,1046.5]): M.add(note(f,0.6),8.6+i*0.13,0.3)
    for k in range(8,11):
        M.add(kick(0.6),k+0.0,0.35); M.add(note(220,0.4),k,0.15)
    M.save('uva.wav')
