"""The rules of the egress proxy, with a real squid and a small DNS server that notes every question.

Skipped without squid. Run: python3 -m unittest tests.test_squid
"""
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SQUID = shutil.which('squid') or shutil.which('squid', path='/usr/sbin:/usr/local/sbin')
# 192.0.2.0/24 and 2001:db8::/32 are for documentation: public for the rules, but nobody answers there.
ZONE = {
    'lan.test': ['192.168.1.10'],
    'loop.test': ['127.0.0.1'],
    'meta.test': ['169.254.169.254'],
    'mixed.test': ['192.0.2.1', '10.0.0.5'],
    'six.test': ['fd00::1'],
    'mapped.test': ['::ffff:10.0.0.1'],
    'bench.test': ['198.18.0.1'],
    'public.test': ['192.0.2.1'],
    'other-public.test': ['192.0.2.2'],
    'other-lan.test': ['10.1.2.3'],
}
# Without IPv6 squid ignores such addresses: the name has none, and nothing is connected (503).
ONLY_V6 = ['six.test', 'mapped.test']
ALLOWED = ['lan.test', 'loop.test', 'meta.test', 'mixed.test', 'bench.test', 'six.test', 'mapped.test', 'public.test']


# squid takes no port for a DNS server, so it is 53, which needs no root in a container.
DNS_IP = '127.0.0.53'


class Dns:
    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            self.sock.bind((DNS_IP, 53))
        except OSError as e:
            self.sock.close()
            raise unittest.SkipTest(f'no DNS server on {DNS_IP}:53: {e}')
        self.sock.settimeout(0.1)
        self.asked = []
        self.open = True
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.thread.start()

    def close(self):
        self.open = False
        self.thread.join()
        self.sock.close()

    def serve(self):
        while self.open:
            try:
                data, peer = self.sock.recvfrom(2048)
            except TimeoutError:
                continue
            pos, labels = 12, []
            while data[pos]:
                labels.append(data[pos + 1:pos + 1 + data[pos]].decode())
                pos += data[pos] + 1
            name = '.'.join(labels).lower()
            kind = struct.unpack('!H', data[pos + 1:pos + 3])[0]
            self.asked.append(name)
            family = {1: socket.AF_INET, 28: socket.AF_INET6}.get(kind)
            found = [socket.inet_pton(family, a) for a in ZONE.get(name, []) if family and (':' in a) == (kind == 28)]
            head = data[:2] + struct.pack('!HHHHH', 0x8180, 1, len(found), 0, 0)
            body = b''.join(b'\xc0\x0c' + struct.pack('!HHIH', kind, 1, 60, len(a)) + a for a in found)
            self.sock.sendto(head + data[12:pos + 5] + body, peer)


def has_ipv6():
    try:
        with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as s:
            s.bind(('::1', 0))
        return True
    except OSError:
        return False


def denied(host):
    return 503 if host in ONLY_V6 and not has_ipv6() else 403


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def open_config(closed):
    """What the extension makes of it for open internet, taken from the shell lines in internet.ts."""
    text = (ROOT / 'vscext/src/internet.ts').read_text(encoding='utf-8')
    rules = re.search(r"<<'EOF'\n(.*?)\nEOF\n", text, re.S).group(1).replace('${MARK}', '# open')
    after = '\n'.join(['acl agent_api dstdomain -n .api.test', *re.findall(r"^  echo '(http_access [^']+)'$", text, re.M)])
    return '\n'.join(x for x in closed.splitlines() if not x.startswith('http_access ')) + f'\n{rules}\n{after}\n'


@unittest.skipUnless(SQUID, 'squid is not installed')
class SquidRules(unittest.TestCase):
    def start(self, is_open=False):
        tmp = Path(tempfile.mkdtemp(prefix='puddibox-squid-'))
        self.addCleanup(shutil.rmtree, tmp, True)
        dns, port = Dns(), free_port()
        self.addCleanup(dns.close)
        (tmp / 'allowed.txt').write_text('\n'.join(ALLOWED) + '\n')
        conf = (ROOT / 'proxy/squid.conf').read_text(encoding='utf-8')
        # Only what ties it to the container. The rules stay as they are.
        for a, b in [('http_port 3128', f'http_port 127.0.0.1:{port}'), ('/run/squid/allowed_domains.txt', str(tmp / 'allowed.txt')),
                     ('/var/cache/squid', str(tmp)), ('stdio:/dev/stdout', f'stdio:{tmp}/access.log'), ('/dev/stderr', f'{tmp}/cache.log'),
                     ('acl localnet src ', 'acl localnet src 127.0.0.1/32 ')]:
            self.assertIn(a, conf)
            conf = conf.replace(a, b)
        if is_open:
            conf = open_config(conf)
        conf += f'\ndns_nameservers {DNS_IP}\nhosts_file none\nconnect_timeout 1 seconds\nforward_timeout 2 seconds\npinger_enable off\n'
        file = tmp / 'squid.conf'
        file.write_text(conf)
        parsed = subprocess.run([SQUID, '-k', 'parse', '-f', str(file)], capture_output=True, text=True, timeout=30)
        self.assertEqual(parsed.returncode, 0, parsed.stderr)
        self.assertNotRegex(parsed.stderr, 'ERROR|FATAL')
        proc = subprocess.Popen([SQUID, '-N', '-f', str(file)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(proc.wait, 10)
        self.addCleanup(proc.kill)
        for _ in range(100):
            try:
                socket.create_connection(('127.0.0.1', port), 1).close()
                break
            except OSError:
                time.sleep(0.1)
        else:
            self.fail((tmp / 'cache.log').read_text())
        dns.asked.clear()

        def connect(host, port_there=443):
            with socket.create_connection(('127.0.0.1', port), 20) as s:
                s.sendall(f'CONNECT {host}:{port_there} HTTP/1.1\r\nHost: {host}:{port_there}\r\n\r\n'.encode())
                return int(s.recv(4096).split()[1])
        return connect, dns

    def test_allowlist(self):
        connect, dns = self.start()
        for host in ALLOWED[:-1]:
            self.assertEqual(connect(host), denied(host), host)
            self.assertIn(host, dns.asked)
        # Not denied: squid tries to connect, and nobody is there.
        self.assertIn(connect('public.test'), (502, 503, 504))
        for port in (22, 80, 8443):
            self.assertEqual(connect('public.test', port), 403, port)
        dns.asked.clear()
        for host in ['secret-data.evil.test', 'other-public.test', 'other-lan.test', '192.0.2.1', '10.0.0.1']:
            self.assertEqual(connect(host), 403, host)
        time.sleep(0.3)
        self.assertEqual(dns.asked, [], 'a name off the allowlist was looked up')

    def test_private_addresses(self):
        """The same ranges in both configurations, and IPv6, which squid here may not be able to connect to."""
        import ipaddress
        sources = [(ROOT / 'proxy/squid.conf', 'to_private'), (ROOT / 'vscext/src/internet.ts', 'private_dst')]
        ranges = [[ipaddress.ip_network(n) for line in re.findall(rf'^acl {name} dst (.+)$', file.read_text('utf-8'), re.M) for n in line.split()] for file, name in sources]
        self.assertEqual(ranges[0], ranges[1])
        for address in ['10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.31.0.1', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
                        '::1', '::', 'fd00::1', 'fe80::1', 'ff02::1', '64:ff9b::a00:1', '64:ff9b:1::a00:1', '2002:a00:1::1']:
            ip = ipaddress.ip_address(address)
            self.assertTrue(any(ip in n for n in ranges[0] if n.version == ip.version), address)
        for address in ['1.1.1.1', '2606:4700:4700::1111']:
            ip = ipaddress.ip_address(address)
            self.assertFalse(any(ip in n for n in ranges[0] if n.version == ip.version), address)

    def test_open_internet(self):
        connect, _ = self.start(is_open=True)
        for host in ['lan.test', 'mixed.test', 'six.test', 'other-lan.test', '10.0.0.1', '8.8.8.8', 'x.api.test']:
            self.assertEqual(connect(host), denied(host), host)
        for host in ['public.test', 'other-public.test']:
            self.assertIn(connect(host), (502, 503, 504), host)


if __name__ == '__main__':
    unittest.main()
