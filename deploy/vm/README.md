# waar Connect on its own VM (inside the station)

Decided 2026-11-05: waar Connect runs on a dedicated Ubuntu VM on the station network instead of the
aaPanel server. The VM has no public IP of its own; it sits behind the station router like the aaPanel
server, with port forwarding for its own ports.

```
 internet ──TCP 8443──► router ──► VM 10.0.0.41  Nginx  ─► 127.0.0.1:8787  app (pages, tokens)
                                                      └─► 127.0.0.1:7880  LiveKit signaling
 internet ──UDP 7882 / UDP 3478 / TCP 7881 ──► router ──► VM  LiveKit media and TURN
                                   (checked 2026-11-08: UDP 7882 is forwarded; UDP 3478 is not yet)
 aaPanel 10.0.0.40 ──rsync hourly──► VM /etc/waar-connect/certs   (Let's Encrypt certificates)
 station PCs ──TCP 443 (80 redirects)──► VM 10.0.0.41  Nginx      (LAN DNS; no port in the address)
```

## Why 8443 and why the certificates come from aaPanel

The station has one public IP and ports 80 and 443 on it belong to the aaPanel server. The VM
therefore serves HTTPS on **8443** and the links carry the port (`https://connect.waar.work:8443/…`).
Browsers need HTTPS for camera and microphone, not port 443. The only loss is the strict office or
hotel firewall that allows nothing but 80 and 443; that guest uses mobile data instead.

Let's Encrypt proves ownership through public port 80 or through the DNS provider's API. Port 80
belongs to aaPanel and waar.work's DNS is at GoDaddy, whose API is closed to small accounts. So aaPanel
keeps the two sites `connect.waar.work` and `media.connect.waar.work` only to issue and renew their
certificates, and an hourly job copies them to the VM. The aaPanel sites themselves answer with a
redirect to port 8443, so a link without the port still works.

**Inside the station the address needs no port** (since 2026-11-16): the LAN DNS points the two names
straight at the VM, and Nginx there answers on **443** as well, with the same certificates; port 80
redirects to HTTPS. So `https://connect.waar.work` (or just `connect.waar.work`) opens the pages from
any station PC. Nothing changes from the internet: the router forwards 8443 only, guest links still
carry the port (`PUBLIC_URL`), and the pages still reach the media server on 8443 (`LIVEKIT_URL`),
inside and outside alike.

## Pieces on the VM

| Piece | Where | Managed by |
|---|---|---|
| Code | `/opt/waar-connect` | this repository (copied with tar over SSH for now) |
| App | `waar-connect-phase0.service`, user `waarconnect`, port 8787 | systemd |
| App config | `/opt/waar-connect/apps/phase0/.env` (PIN, LiveKit key and secret) | root only |
| LiveKit + Redis | `/opt/waar-connect-media` (docker compose, host network), from `../media` | `docker compose` |
| Nginx | `/etc/nginx/sites-available/waar-connect.conf` (from `nginx-connect.conf`) | systemd |
| Certificates | `/etc/waar-connect/certs/<name>/{fullchain,privkey}.pem`, owner `certsync` | aaPanel job |
| Certificate reload | `waar-certs.path` → `waar-certs.service` → `/usr/local/sbin/waar-certs-apply` | systemd |
| Firewall | ufw: 22/tcp, 8443/tcp, 443/tcp and 80/tcp (used inside the station only), 7881/tcp, 7882/udp, 3478/udp; for NDI, 5353/udp from the VM's two networks and 5960 to 5999 (TCP and UDP) from the station networks that send or take NDI (`NDI_NETWORKS` in `install-gateway.sh`) | ufw |
| Public IP on lo (TURN hairpin) | `waar-hairpin.service` → `/usr/local/sbin/waar-hairpin`, IP kept in `/etc/waar-connect/public-ip` | systemd |
| Gateway (NDI return into the rooms) | `waar-connect-gateway.service`, user `waarconnect`, no port; `/opt/waar-connect/apps/gateway/.env` holds the token shared with the API | systemd, `install-gateway.sh` |
| NDI runtime | `/usr/local/lib/libndi.so.6` from the NDI SDK for Linux; licence texts in `/usr/local/share/doc/ndi/` | `install-gateway.sh --accept-ndi-license` |
| mDNS watch (NDI discovery) | `waar-mdns-watch.timer` → `waar-mdns-watch.service` → `/usr/local/sbin/waar-mdns-watch`: every minute, restarts `avahi-daemon` when it has not finished starting (then no NDI source is announced) | systemd, `install-gateway.sh` |
| libyuv (fits pictures for the NDI outputs) | Ubuntu package `libyuv0` (`/usr/lib/x86_64-linux-gnu/libyuv.so.0`); without it the gateway fits in JavaScript, too slowly for 1080p at 25 a second | `install-gateway.sh` (apt) |
| Second NIC (station NDI network) | `ens37`, 10.100.1.0/24 by DHCP from the MikroTik at 10.100.1.1; `/etc/netplan/60-ens37.yaml` (from `netplan-ens37.yaml`) | netplan |

## Install

On the VM, as a sudo user, with the repository at `/opt/waar-connect`:

```bash
sudo bash /opt/waar-connect/deploy/vm/install.sh
```

The firewall rules live in `firewall.sh`, which the installers call. `SKIP_FIREWALL=1` in front of an
installer leaves the machine's firewall alone; `sudo bash /opt/waar-connect/deploy/vm/firewall.sh`
then turns it on by hand when the machine is ready. The media installer writes the machine's own
network interface (the one the default route leaves by) into `livekit.yaml`; `MEDIA_IFACE` overrides.

On the aaPanel server, as root, once:

```bash
install -m 755 deploy/vm/certsync-to-vm.sh /usr/local/sbin/waar-certsync
ssh-keygen -t ed25519 -f /root/.ssh/waar-certsync -N ""
echo '17 * * * * root /usr/local/sbin/waar-certsync >>/var/log/waar-certsync.log 2>&1' > /etc/cron.d/waar-certsync
```

Then put `/root/.ssh/waar-certsync.pub` into `/home/certsync/.ssh/authorized_keys` on the VM
(restricted with `from="10.0.0.40"`) and run `/usr/local/sbin/waar-certsync` once. Nginx on the VM
starts serving as soon as both certificates are present.

## Router and LAN DNS

- **Port forwarding** to 10.0.0.41: TCP 8443, TCP 7881, UDP 7882, UDP 3478. Nothing else (443 and 80
  stay with the aaPanel server; the VM answers them for the station's own machines only).
- **DHCP reservation** for 10.0.0.41 (the VM takes its address from the router).
- **LAN DNS**: the router answers `*.waar.work` with 10.0.0.40 for devices inside the station. Add
  overrides so `connect.waar.work` and `media.connect.waar.work` resolve to 10.0.0.41 inside; outside,
  public DNS already points both names at the station's public IP.
- **The VM's own names.** The API and the gateway reach the media server by name
  (`LIVEKIT_URL=wss://media.connect.waar.work:8443`), so the VM must not depend on those router
  overrides. `/etc/hosts` on the VM carries
  `127.0.0.1 connect.waar.work media.connect.waar.work` (added 2026-11-11, a copy of the file before
  it is `/etc/hosts.before-waar-connect-names`). That day the router stopped answering the two names
  with 10.0.0.41 and gave 10.0.0.40 instead: after the next restart the return feeds stayed at
  "frames arrive; the room is not connected yet" and the room pages answered 500, until the names
  were pinned. Devices inside the station still need the router overrides; without them the pages
  do not open by name from the LAN.

## Checks

- On the VM: `curl -s 127.0.0.1:8787/api/health` and `curl -s 127.0.0.1:7880` (answers `OK`).
- From the LAN: `curl -sk --resolve connect.waar.work:8443:10.0.0.41 https://connect.waar.work:8443/api/health`;
  without the port: `curl -s https://connect.waar.work/api/v1/health` and `curl -sI http://connect.waar.work/`
  (301 to HTTPS).
- From outside, after the router rules: `https://connect.waar.work:8443/` opens the launcher; a phone
  on mobile data shows `direct` in its status pill.

## Gateway

`sudo bash /opt/waar-connect/deploy/vm/install-gateway.sh --accept-ndi-license` after `install-api.sh`:
puts a shared `GATEWAY_TOKEN` into the API's and the gateway's `.env`, downloads the NDI SDK for Linux
and installs its runtime (the flag is your acceptance of the NDI SDK licence), builds, and starts
`waar-connect-gateway`. Without the flag everything but the runtime is done and the service stays
stopped. The admin then names the NDI source per studio under `/app/admin`, with the picture size and bitrate the
gateway sends for it (default 540p at 1500 kbit/s, about a quarter of 1080p to encode). NDI senders on a
subnet the VM is not on are listed under **Admin → NDI senders on other networks** (mDNS does not cross the
router); `NDI_EXTRA_IPS` in the gateway `.env` is added to that list.

### Second NIC: the station's NDI network

Since 2026-11-09 the VM has a second VMXNET3 NIC, `ens37`, on the station's NDI network
10.100.1.0/24, so NDI senders there are found by mDNS and received directly. `netplan-ens37.yaml`
is the configuration (`/etc/netplan/60-ens37.yaml`, mode 600, then `netplan apply`):

- DHCP for the address only (the MikroTik at 10.100.1.1 leases it; 10.100.1.105 at the time of
  writing). The default route and DNS stay on `ens34`, where the public port forwards arrive.
- Routing table 100 with a rule `from 10.100.1.0/24`: whatever reaches the VM on `ens37` is answered
  through `ens37`, so the host is symmetric on both networks.
- ufw allows mDNS (5353/udp) from 10.100.1.0/24 as well (`install-gateway.sh` adds both rules).
- LiveKit keeps `rtc.interfaces.includes: [ens34]`: no ICE candidates on the NDI network. Station PCs
  reach the rooms the same way as before.

Measured 2026-11-09: 10.100.1.1 and 10.0.0.1 are one router (same MAC) on two VLANs, and it does
not pass traffic from 10.100.1.0/24 to the ENG network 10.1.1.0/24. "ENG07 (WAAR PGM on ENG07)" at
10.1.1.107 therefore still arrives over `ens34` through 10.0.0.1 and stays in `NDI_EXTRA_IPS`; the
NDI network's own senders ("NDI (OUT 1)" at 10.100.1.112) no longer need an entry there.

The station has more NDI subnets than the VM has legs (2026-11-09: "PCR2-INGEST" at 10.100.2.102, reached
through 10.0.0.1 but not found by mDNS), so the admin's list (Admin → NDI senders on other networks) holds 10.1.1.107 and
10.100.2.102 for now and grows by one address per machine. Two ways out of that list: have the MikroTik repeat mDNS from the NDI VLANs
into 10.0.0.0/24 (RouterOS 7.16+, `/ip/dns set mdns-repeat-ifaces=…`), or run the NDI discovery server
(`ndi-discovery-server` ships in the SDK tarball, `bin/x86_64-linux-gnu/`) on the VM and point every NDI
sender in the station at it, which turns mDNS off on those senders. Neither is set up yet.

## Moving to another server

Prepared 2026-11-17 for a physical server (Supermicro X8DTU, two Xeon E5620, at 10.0.0.43) that takes
over from the VM. The idea: the new server is installed and tested beside the old one, then takes the
old one's **address**, so nothing around it changes: the router's port forwards, the LAN DNS, the
addresses station NDI receivers have typed in. The old server is powered off and never changed, which
makes it the way back.

**Install beside the old server** (on the new one, firewall left for later):

```bash
sudo SKIP_FIREWALL=1 bash /opt/waar-connect/deploy/vm/install.sh
sudo SKIP_FIREWALL=1 bash /opt/waar-connect/deploy/vm/install-api.sh
sudo SKIP_FIREWALL=1 bash /opt/waar-connect/deploy/vm/install-gateway.sh --accept-ndi-license
```

Between the first and the second: copy the two certificate folders from the old server's
`/etc/waar-connect/certs` (tar over SSH, owner `certsync`), and pin the names
(`127.0.0.1 connect.waar.work media.connect.waar.work` in `/etc/hosts`), because the LAN DNS still
points them at the old server. Each server has its own media-server key, database password and
gateway token; none of them is copied. Then, by hand: `sudo bash /opt/waar-connect/deploy/vm/firewall.sh`.

**The NDI network port.** `netplan-ens37.yaml` with the new server's port name and `optional: true`
(so an unplugged port does not hold up the boot), as `/etc/netplan/60-<port>.yaml`. It takes its
address by DHCP as soon as the cable is in.

**The scripts** (`deploy/vm/move/`, run from the development PC):

| Script | What it does |
|---|---|
| `copy-data.sh <from> <to>` | Copies the database (`pg_dump` into `pg_restore --clean --single-transaction`), restarts the target's API and gateway, compares the rows of every table. About ten seconds. Safe to run as a rehearsal: the source is only read. |
| `switch.sh` | The move: refuses while a guest is connected; stops the old server's API and gateway; copies the data; powers the old server off; gives the new one the address as a static netplan file (`/etc/netplan/90-waar-connect-address.yaml`) under a four-minute safety timer that puts its DHCP address back if it cannot be reached; sends a gratuitous ARP; restarts the mDNS daemon, the media server, the API and the gateway; checks through the public names. `REHEARSE=1` does only the address part, with the server's own address, and puts it back. |
| `back.sh` | The way back: the new server stops serving and returns to its DHCP address; the old server is powered on by hand and comes up as it was. Changes made on the new server meanwhile are carried back with `copy-data.sh`. |

The new server's SSH host key is filed under a name of its own (`ssh -o HostKeyAlias=waar-connect-pc`),
because after the switch it answers at the address the old server's key is filed under.

**Afterwards**

- The old server stays off: the router's DHCP reservation gives it the same address. Take it out of
  the hypervisor's autostart.
- Certificate renewal: the aaPanel job copies to `certsync@10.0.0.41`, which is now the new server.
  On the new server, put aaPanel's public key in place (`/home/certsync/.ssh/authorized_keys`, the
  same line as on the old server, restricted with `from="10.0.0.40"`); on the aaPanel server,
  `ssh-keygen -R 10.0.0.41` as root, then run `/usr/local/sbin/waar-certsync` once. Until then the
  hourly job fails without harm; it matters only when the certificates renew (they end 2027-02-03).
- Outside check: a phone on mobile data opens `https://connect.waar.work:8443/`.

Measured before the move (2026-11-17, a 720p test guest fitted into 1080i50, a receiver connected):
one slot costs 0.83 of a core on the E5620 server and 0.87 on the VM (E5-2680 v2), although
benchmark tables put the E5620 about 40% behind per core.

## The server since 2026-12-09

The Supermicro left the network around 2026-11-23 and was replaced by a small PC, installed fresh
on 2026-12-09 with the three installers (`SKIP_FIREWALL=1`) and an empty database:

| | |
|---|---|
| Machine | Gigabyte B75M-D3H, Core i3-2120 (2 cores, 4 threads, AVX without AVX2), 8 GB, 56 GB SSD, Ubuntu 24.04 |
| Graphics card | Quadro P2000, driver 580 (the last branch for this card generation): `nvidia-headless-580 nvidia-utils-580 libnvidia-encode-580 libnvidia-decode-580` with `linux-headers-generic` (DKMS), then one reboot |
| Addresses | `enp3s0`: 10.0.0.41 (the router forwards the public ports to it) and 10.0.0.43 as a second address, because the station DNS still answers the names with it. 10.0.0.41 must stay first: it is then the server's source address. `/etc/netplan/90-waar-connect-address.yaml` |
| Not there | No port on the NDI network 10.100.1.0/24 (one network port only); no certificate copy from aaPanel yet (see "Moving to another server", Afterwards); the firewall is turned on by hand with `firewall.sh` |
| SSH from the development PC | `-o HostKeyAlias=waar-connect-pc2`: the address 10.0.0.41 has had three machines |

What it carries, measured with test guests whose senders ran on the same PC (so the real room is
larger): 1080i50 output, 2 slots at a full 25 frames a second and 3 slots at 24.7; 720p25 output,
4 slots at 24.6 with the PC nearly full of the test's own senders. For four guests at once on this
PC the studios' NDI output is set to 720p25; at 1080i50 it is a two-guest machine. See the cost
table in `apps/gateway/README.md`.

## Updating the app

From the development PC (the API, web and gateway build together; `.env` files stay on the VM):

```bash
C=$(git rev-parse --short HEAD); tar --exclude=node_modules --exclude=dist --exclude=.git --exclude='.env' -czf - . | ssh -i ~/.ssh/waar-connect meysam@10.0.0.41 "sudo tar -xzf - -C /opt/waar-connect && cd /opt/waar-connect && sudo npm ci --no-audit --no-fund && sudo env WC_COMMIT=$C npm run -s build && sudo chown -R waarconnect:waarconnect /opt/waar-connect && (cd apps/api && sudo -u waarconnect node --env-file=.env dist/db/migrate.js) && sudo systemctl restart waar-connect-api waar-connect-phase0 waar-connect-gateway"
```

The commit hash is read on this PC first: the VM holds no git checkout, so inside the quoted remote command it would come out empty.

That command does not touch Nginx. After a change to `nginx-connect.conf`, on the VM:

```bash
sudo install -m 644 /opt/waar-connect/deploy/vm/nginx-connect.conf /etc/nginx/sites-available/waar-connect.conf && sudo nginx -t && sudo systemctl reload nginx
```

The site's root (`/`) redirects to the landing page `/app/` since 2026-11-10; the phase 0 test page that used to answer there is at `/index.html`.
