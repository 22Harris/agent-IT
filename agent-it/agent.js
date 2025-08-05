const si = require('systeminformation');
const axios = require('axios');
const os = require('os');
const { exec } = require('child_process');
const config = require('./config.json');

// Fonctions pour détecter les applications installées par OS
async function getInstalledApps() {
  const platform = os.platform();
  
  try {
    if (platform === 'linux') {
      return await getLinuxApps();
    } else if (platform === 'win32') {
      return await getWindowsApps();
    } else if (platform === 'darwin') {
      return await getMacApps();
    }
    return [];
  } catch (err) {
    console.error('Error getting installed apps:', err.message);
    return [];
  }
}

async function getLinuxApps() {
  return new Promise((resolve, reject) => {
    // Essayer d'abord avec dpkg (Debian/Ubuntu)
    exec('dpkg --get-selections', (error, stdout) => {
      if (!error) {
        const apps = stdout.split('\n')
          .filter(line => line.trim() && !line.includes('deinstall'))
          .map(line => {
            const [name, status] = line.split(/\s+/);
            return { name, type: 'deb', status };
          });
        return resolve(apps);
      }

      // Si dpkg échoue, essayer avec rpm (RedHat/Fedora)
      exec('rpm -qa --queryformat "%{NAME}\t%{VERSION}\t%{INSTALLTIME:date}\n"', (rpmError, rpmStdout) => {
        if (rpmError) return reject(new Error('No compatible package manager found'));

        const apps = rpmStdout.split('\n')
          .filter(line => line.trim())
          .map(line => {
            const [name, version, installDate] = line.split('\t');
            return { name, version, type: 'rpm', installDate };
          });
        resolve(apps);
      });
    });
  });
}

async function getWindowsApps() {
  return new Promise((resolve, reject) => {
    const psCommand = `
      Get-ItemProperty HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* |
      Where-Object { $_.DisplayName -ne $null } |
      Select-Object DisplayName, DisplayVersion, Publisher, InstallDate, EstimatedSize |
      ConvertTo-Json
    `;

    exec(`powershell -Command "${psCommand}"`, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout) => {
      if (error) return reject(error);

      try {
        const apps = JSON.parse(stdout);
        resolve(apps.map(app => ({
          name: app.DisplayName,
          version: app.DisplayVersion,
          publisher: app.Publisher,
          installDate: app.InstallDate,
          size: app.EstimatedSize ? `${Math.round(app.EstimatedSize / 1024)} MB` : 'Unknown'
        })));
      } catch (parseError) {
        reject(parseError);
      }
    });
  });
}

async function getMacApps() {
  return new Promise((resolve, reject) => {
    const command = `
      system_profiler SPApplicationsDataType -json 2>/dev/null ||
      mdfind "kMDItemKind == Application" -0 |
      xargs -0 mdls -name kMDItemCFBundleIdentifier -name kMDItemCFBundleName -name kMDItemVersion |
      awk 'BEGIN { RS=""; FS="\\n" } {
        split($1, id, "= ");
        split($2, name, "= ");
        split($3, version, "= ");
        print name[2] "\\t" version[2] "\\t" id[2]
      }'
    `;

    exec(command, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout) => {
      if (error) return reject(error);

      // Essayer de parser comme JSON d'abord (system_profiler)
      if (stdout.trim().startsWith('{')) {
        try {
          const result = JSON.parse(stdout);
          const apps = result.SPApplicationsDataType.map(app => ({
            name: app._name,
            version: app.version,
            path: app.path,
            identifier: app.app_store?.app_store_id || 'N/A'
          }));
          return resolve(apps);
        } catch (e) {
          // Continuer avec le parsing alternatif si JSON échoue
        }
      }

      // Méthode alternative (mdfind)
      const apps = stdout.split('\n')
        .filter(line => line.trim())
        .map(line => {
          const [name, version, identifier] = line.split('\t');
          return { name, version, identifier };
        });
      resolve(apps);
    });
  });
}

// Fonction principale de collecte des informations système
async function collectSystemInfo() {
  try {
    const [
      osInfo,
      cpu,
      mem,
      disk,
      netIfaces,
      system,
      bios,
      baseboard,
      battery,
      users,
      uptime,
      netConnections,
      diskLayout,
      processes
    ] = await Promise.all([
      si.osInfo(),
      si.cpu(),
      si.mem(),
      si.fsSize(),
      si.networkInterfaces(),
      si.system(),
      si.bios(),
      si.baseboard(),
      si.battery(),
      si.users(),
      si.time(),
      si.networkConnections(),
      si.diskLayout(),
      si.processes()
    ]);

    // Collecte des informations réseau détaillées
    const networkInfo = await Promise.all(
      netIfaces.map(async (iface) => {
        try {
          const stats = await si.networkStats(iface.iface);
          return {
            interface: iface.iface,
            ip4: iface.ip4,
            ip6: iface.ip6,
            mac: iface.mac,
            speed: stats[0]?.speed || null,
            state: stats[0]?.operstate || 'unknown',
            tx: stats[0]?.tx_bytes || 0,
            rx: stats[0]?.rx_bytes || 0
          };
        } catch (err) {
          console.error(`Error getting stats for interface ${iface.iface}:`, err.message);
          return {
            interface: iface.iface,
            error: err.message
          };
        }
      })
    );

    // Récupération des applications installées
    const installedApps = await getInstalledApps();

    // Construction de l'objet final
    return {
      system: {
        hostname: os.hostname(),
        platform: os.platform(),
        uptime: os.uptime(),
        time: new Date().toISOString()
      },
      os: {
        distro: osInfo.distro,
        platform: osInfo.platform,
        release: osInfo.release,
        kernel: osInfo.kernel,
        arch: os.arch(),
        codename: osInfo.codename || null
      },
      hardware: {
        manufacturer: system.manufacturer,
        model: system.model,
        serial: system.serial,
        uuid: system.uuid,
        bios: {
          vendor: bios.vendor,
          version: bios.version,
          releaseDate: bios.releaseDate
        },
        baseboard: {
          manufacturer: baseboard.manufacturer,
          model: baseboard.model,
          version: baseboard.version
        }
      },
      cpu: {
        manufacturer: cpu.manufacturer,
        brand: cpu.brand,
        speed: cpu.speed,
        cores: cpu.cores,
        physicalCores: cpu.physicalCores,
        processors: cpu.processors
      },
      memory: {
        total: mem.total,
        free: mem.free,
        used: mem.used,
        active: mem.active,
        available: mem.available
      },
      storage: {
        disks: diskLayout.map(d => ({
          device: d.device,
          type: d.type,
          name: d.name,
          vendor: d.vendor,
          size: d.size,
          interfaceType: d.interfaceType
        })),
        filesystems: disk.map(fs => ({
          fs: fs.fs,
          type: fs.type,
          size: fs.size,
          used: fs.used,
          mount: fs.mount
        }))
      },
      battery: battery.hasbattery ? {
        level: battery.percent,
        charging: battery.ischarging,
        remaining: battery.timeremaining
      } : null,
      network: {
        interfaces: networkInfo,
        connections: netConnections.slice(0, 20), // Limité à 20 connexions
        gateway: (await si.networkGatewayDefault())?.gateway || null
      },
      users: users.map(u => ({
        user: u.user,
        terminal: u.tty,
        date: u.date,
        time: u.time,
        ip: u.ip || null
      })),
      processes: {
        total: processes.all,
        running: processes.running,
        list: processes.list.slice(0, 10).map(p => ({ // Top 10 processus
          pid: p.pid,
          name: p.name,
          cpu: p.cpu,
          mem: p.mem
        }))
      },
      installedApps: installedApps.slice(0, 50) // Limité à 50 apps
    };
  } catch (err) {
    console.error('Error collecting system info:', err);
    throw err;
  }
}

// Fonction d'envoi du rapport
async function sendReport() {
  try {
    const report = await collectSystemInfo();
    const response = await axios.post(config.apiUrl, report, {
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-ID': report.system.uuid || os.hostname()
      },
      timeout: 10000
    });
    
    console.log('✅ Report successfully sent');
    return {
      success: true,
      status: response.status,
      data: response.data
    };
  } catch (err) {
    console.error('❌ Failed to send report:', err.message);
    
    if (err.response) {
      console.error('Server response:', {
        status: err.response.status,
        data: err.response.data
      });
    }
    
    return {
      success: false,
      error: err.message
    };
  }
}

// Exécution principale
(async () => {
  try {
    await sendReport();
  } catch (err) {
    console.error('Fatal error:', err);
    process.exit(1);
  }
})();