// api/anime.js - Direct Otakudesu Extractor + Consumet HLS (.m3u8) + Jikan Fallback
const OTAKU_DOMAINS = [
  'https://otakudesu.cloud',
  'https://otakudesu.best',
  'https://otakudesu.blog',
  'https://otakudesu.cam'
];

const CONSUMET_MIRRORS = [
  'https://consumet-api-clone.vercel.app/anime/gogoanime',
  'https://api-consumet-org-gamma.vercel.app/anime/gogoanime'
];

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
};

async function fetchTextWithTimeout(urls, timeoutMs = 7000) {
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(url, { signal: controller.signal, headers: BROWSER_HEADERS });
      clearTimeout(timer);
      if (res.ok) {
        const text = await res.text();
        if (text && text.length > 500 && !text.includes('Just a moment...')) {
          return { text, baseUrl: new URL(url).origin };
        }
      }
    } catch (_) {}
  }
  return null;
}

async function fetchJsonWithTimeout(urls, timeoutMs = 6500) {
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'], 'Accept': 'application/json' }
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data) return data;
      }
    } catch (_) {}
  }
  return null;
}

// Parser HTML ringan tanpa library eksternal untuk kartu anime Otakudesu
function parseOtakuCards(html) {
  const results = [];
  const itemRegex = /<div class="detpost">([\s\S]*?)<\/li>/gi;
  let match;
  while ((match = itemRegex.exec(html)) !== null) {
    const block = match[1];
    const epMatch = block.match(/<div class="epz">\s*([^<]+)\s*<\/div>/i);
    const dayMatch = block.match(/<div class="epztipe">\s*([^<]+)\s*<\/div>/i);
    const linkMatch = block.match(/<a href="([^"]+)"/i);
    const imgMatch = block.match(/<img[^>]+src="([^"]+)"/i);
    const titleMatch = block.match(/<h2 class="jdlflm">([^<]+)<\/h2>/i);

    if (titleMatch && linkMatch) {
      const urlParts = linkMatch[1].replace(/\/$/, '').split('/');
      const slug = urlParts[urlParts.length - 1];
      results.push({
        title: titleMatch[1].trim(),
        slug,
        poster: imgMatch ? imgMatch[1] : '',
        episode: epMatch ? epMatch[1].trim() : 'Sub Indo',
        releaseDay: dayMatch ? dayMatch[1].trim() : 'Ongoing',
        score: 'Sub Indo'
      });
    }
  }
  return results;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { type = 'ongoing', q = '', slug = '', ep = '', title = '', page = '1' } = req.query;
  const p = Math.max(1, parseInt(page, 10) || 1);

  try {
    // 1. ONGOING ANIME (Sub Indo Langsung)
    if (type === 'ongoing') {
      const pageRes = await fetchTextWithTimeout(
        OTAKU_DOMAINS.map((d) => `${d}/ongoing-anime/page/${p}/`)
      );
      let list = pageRes ? parseOtakuCards(pageRes.text) : [];

      if (list.length === 0) {
        const jikan = await fetchJsonWithTimeout([`https://api.jikan.moe/v4/seasons/now?page=${p}&limit=16`]);
        list = (jikan?.data || []).map((a) => ({
          title: a.title,
          slug: `mal-${a.mal_id}`,
          poster: a.images?.jpg?.large_image_url || '',
          episode: a.episodes ? `${a.episodes} Eps` : 'Ongoing',
          releaseDay: a.broadcast?.day || 'Mingguan',
          score: a.score || 'N/A'
        }));
      }
      return res.status(200).json({ success: true, data: list });
    }

    // 2. COMPLETED ANIME
    if (type === 'completed') {
      const pageRes = await fetchTextWithTimeout(
        OTAKU_DOMAINS.map((d) => `${d}/complete-anime/page/${p}/`)
      );
      let list = pageRes ? parseOtakuCards(pageRes.text) : [];

      if (list.length === 0) {
        const jikan = await fetchJsonWithTimeout([`https://api.jikan.moe/v4/top/anime?filter=bypopularity&page=${p}&limit=16`]);
        list = (jikan?.data || []).map((a) => ({
          title: a.title,
          slug: `mal-${a.mal_id}`,
          poster: a.images?.jpg?.large_image_url || '',
          episode: a.episodes ? `${a.episodes} Eps (Tamat)` : 'Completed',
          releaseDay: a.year ? `Tahun ${a.year}` : 'Completed',
          score: a.score || 'N/A'
        }));
      }
      return res.status(200).json({ success: true, data: list });
    }

    // 3. JADWAL RELEASE
    if (type === 'schedule') {
      const jikanSched = await fetchJsonWithTimeout(['https://api.jikan.moe/v4/schedules?limit=24']);
      const grouped = {};
      const dayMap = {
        Mondays: 'Senin', Tuesdays: 'Selasa', Wednesdays: 'Rabu',
        Thursdays: 'Kamis', Fridays: 'Jumat', Saturdays: 'Sabtu', Sundays: 'Minggu'
      };
      (jikanSched?.data || []).forEach((a) => {
        const dayName = dayMap[a.broadcast?.day] || a.broadcast?.day || 'Lainnya';
        if (!grouped[dayName]) grouped[dayName] = [];
        grouped[dayName].push({
          title: a.title,
          slug: `mal-${a.mal_id}`,
          poster: a.images?.jpg?.large_image_url || '',
          episode: a.episodes ? `${a.episodes} Eps` : 'Ongoing',
          releaseDay: a.broadcast?.time ? `${a.broadcast.time} JST` : dayName,
          score: a.score || 'N/A'
        });
      });
      const schedule = Object.entries(grouped).map(([day, animeList]) => ({ day, animeList }));
      return res.status(200).json({ success: true, data: schedule });
    }

    // 4. SEARCH ANIME
    if (type === 'search') {
      const encodedQ = encodeURIComponent(q);
      const searchPage = await fetchTextWithTimeout(
        OTAKU_DOMAINS.map((d) => `${d}/?s=${encodedQ}&post_type=anime`)
      );
      const list = [];
      if (searchPage) {
        const liRegex = /<li style="list-style:none;">([\s\S]*?)<\/li>/gi;
        let m;
        while ((m = liRegex.exec(searchPage.text)) !== null) {
          const b = m[1];
          const linkM = b.match(/<h2><a href="([^"]+)"[^>]*>([^<]+)<\/a><\/h2>/i);
          const imgM = b.match(/<img[^>]+src="([^"]+)"/i);
          if (linkM) {
            const parts = linkM[1].replace(/\/$/, '').split('/');
            list.push({
              title: linkM[2].trim(),
              slug: parts[parts.length - 1],
              poster: imgM ? imgM[1] : '',
              episode: 'Sub Indo',
              releaseDay: 'Otakudesu',
              score: 'Sub Indo'
            });
          }
        }
      }

      if (list.length === 0) {
        const jikan = await fetchJsonWithTimeout([`https://api.jikan.moe/v4/anime?q=${encodedQ}&limit=16`]);
        (jikan?.data || []).forEach((a) => {
          list.push({
            title: a.title,
            slug: `mal-${a.mal_id}`,
            poster: a.images?.jpg?.large_image_url || '',
            episode: a.episodes ? `${a.episodes} Eps` : 'Anime',
            releaseDay: a.status || 'Anime',
            score: a.score || 'N/A'
          });
        });
      }
      return res.status(200).json({ success: true, data: list });
    }

    // 5. DETAIL ANIME + DAFTAR EPISODE STREAMING (OTAKUDESU + CONSUMET FALLBACK)
    if (type === 'detail' && slug) {
      let resolvedSlug = slug;
      let episodes = [];
      let synopsis = '';
      let poster = '';
      let totalEpisodes = '';
      let score = '-';
      let status = 'Ongoing';
      let finalTitle = title || slug.replace(/-/g, ' ');
      let trailerUrl = '';

      // Jika dari MAL, cari slug Otakudesu dulu via pencarian judul
      if (slug.startsWith('mal-') && title) {
        const cleanQ = title.replace(/\([^)]*\)/g, '').split(':')[0].trim();
        const sPage = await fetchTextWithTimeout(
          OTAKU_DOMAINS.map((d) => `${d}/?s=${encodeURIComponent(cleanQ)}&post_type=anime`)
        );
        if (sPage) {
          const firstMatch = sPage.text.match(/<h2><a href="([^"]+)"/i);
          if (firstMatch) {
            const parts = firstMatch[1].replace(/\/$/, '').split('/');
            resolvedSlug = parts[parts.length - 1];
          }
        }
      }

      // Ambil halaman detail Otakudesu
      if (!resolvedSlug.startsWith('mal-')) {
        const detailPage = await fetchTextWithTimeout(
          OTAKU_DOMAINS.map((d) => `${d}/anime/${encodeURIComponent(resolvedSlug)}/`)
        );
        if (detailPage) {
          const html = detailPage.text;
          const titleM = html.match(/<div class="jdlrx">\s*<h1>([^<]+)<\/h1>/i);
          if (titleM) finalTitle = titleM[1].replace(/Subtitle Indonesia/i, '').trim();

          const imgM = html.match(/<div class="fotoanime">[\s\S]*?<img[^>]+src="([^"]+)"/i);
          if (imgM) poster = imgM[1];

          const sinopM = html.match(/<div class="sinopc">([\s\S]*?)<\/div>/i);
          if (sinopM) synopsis = sinopM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

         const epRegex = /<a href="([^"]*\/episode\/[^"]+)"[^>]*>([^<]+)<\/a>/gi;
          const seenEpSlugs = new Set();
          let em;
          while ((em = epRegex.exec(html)) !== null) {
            const epParts = em[1].replace(/\/$/, '').split('/');
            const epSlug = epParts[epParts.length - 1];
            if (epSlug && !seenEpSlugs.has(epSlug)) {
              seenEpSlugs.add(epSlug);
              episodes.push({
                title: em[2].trim(),
                slug: `otaku:${epSlug}`
              });
            }
          }
      }

      // Jika episode Otakudesu kosong, cari otomatis di Consumet Gogoanime (HLS .m3u8)
      if (episodes.length === 0 && finalTitle) {
        const cleanName = finalTitle.replace(/\([^)]*\)/g, '').trim();
        const cSearch = await fetchJsonWithTimeout(
          CONSUMET_MIRRORS.map((m) => `${m}/${encodeURIComponent(cleanName)}`)
        );
        const firstAnime = cSearch?.results?.[0];
        if (firstAnime?.id) {
          const cInfo = await fetchJsonWithTimeout(
            CONSUMET_MIRRORS.map((m) => `${m}/info/${encodeURIComponent(firstAnime.id)}`)
          );
          if (Array.isArray(cInfo?.episodes)) {
            episodes = cInfo.episodes.slice().reverse().map((e) => ({
              title: `Episode ${e.number}`,
              slug: `consumet:${e.id}`
            }));
          }
        }
      }

      // Lengkapi sinopsis, total episode & trailer dari Jikan API
      if (!synopsis || !totalEpisodes || !poster) {
        const jikanUrl = slug.startsWith('mal-')
          ? `https://api.jikan.moe/v4/anime/${slug.replace('mal-', '')}`
          : `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(finalTitle)}&limit=1`;
        const jRes = await fetchJsonWithTimeout([jikanUrl]);
        const mal = Array.isArray(jRes?.data) ? jRes.data[0] : jRes?.data;
        if (mal) {
          if (!synopsis) synopsis = mal.synopsis || '';
          if (!poster) poster = mal.images?.jpg?.large_image_url || '';
          if (!totalEpisodes) totalEpisodes = mal.episodes ? `${mal.episodes} Episode` : 'Ongoing';
          score = mal.score || '-';
          status = mal.status || 'Ongoing';
          trailerUrl = mal.trailer?.embed_url || '';
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          title: finalTitle,
          slug: resolvedSlug,
          poster: poster || 'https://placehold.co/300x400?text=No+Poster',
          synopsis: synopsis || 'Sinopsis belum tersedia.',
          totalEpisodes: totalEpisodes || `${episodes.length || '?'} Episode`,
          score,
          status,
          trailerUrl,
          episodes
        }
      });
    }

    // 6. STREAMING EPISODE (Dukung Otakudesu Embed & Consumet .m3u8)
    if (type === 'episode' && ep) {
      // A. Consumet HLS (.m3u8)
      if (ep.startsWith('consumet:')) {
        const epId = ep.replace('consumet:', '');
        const watchData = await fetchJsonWithTimeout(
          CONSUMET_MIRRORS.map((m) => `${m}/watch/${encodeURIComponent(epId)}`)
        );
        const sources = watchData?.sources || [];
        const bestSource = sources.find((s) => s.quality === '720p')
          || sources.find((s) => s.quality === 'default')
          || sources[0];

        return res.status(200).json({
          success: true,
          data: {
            streamType: 'hls',
            streamUrl: bestSource?.url || '',
            servers: sources.map((s) => ({
              label: `HLS ${s.quality || 'Auto'}`,
              url: s.url,
              streamType: 'hls'
            }))
          }
        });
      }

      // B. Otakudesu Direct Embed Iframe
      const cleanEpSlug = ep.replace('otaku:', '');
      const epPage = await fetchTextWithTimeout(
        OTAKU_DOMAINS.map((d) => `${d}/episode/${encodeURIComponent(cleanEpSlug)}/`)
      );

      let iframeSrc = '';
      if (epPage) {
        const iframeM = epPage.text.match(/<div class="responsive-embed-stream">[\s\S]*?<iframe[^>]+src="([^"]+)"/i)
          || epPage.text.match(/<iframe[^>]+src="(https?:\/\/[^"]+)"/i);
        if (iframeM) iframeSrc = iframeM[1];
      }

      return res.status(200).json({
        success: true,
        data: {
          streamType: 'iframe',
          streamUrl: iframeSrc,
          servers: iframeSrc ? [{ label: 'Server Utama (Sub Indo)', url: iframeSrc, streamType: 'iframe' }] : []
        }
      });
    }

    return res.status(400).json({ success: false, error: 'Parameter tidak valid.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}
