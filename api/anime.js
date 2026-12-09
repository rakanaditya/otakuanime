// api/anime.js - Free Otakudesu Scraper / API Aggregator
const API_SOURCES = [
  'https://wajik-anime-api.vercel.app/otakudesu',
  'https://otakudesu-unofficial-api.vercel.app/v1',
  'https://api.consumet.org/anime/gogoanime'
];

async function fetchWithFallback(paths) {
  for (const url of paths) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json();
        return data;
      }
    } catch (_) {
      // Lanjut ke mirror berikutnya
    }
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { type = 'ongoing', q = '', slug = '', ep = '' } = req.query;

  try {
    // 1. ANIME SEDANG TAYANG (ONGOING)
    if (type === 'ongoing') {
      const data = await fetchWithFallback([
        `${API_SOURCES[0]}/ongoing`,
        `${API_SOURCES[1]}/ongoing-anime/1`
      ]);

      const rawList =
        data?.data?.animeList ||
        data?.data ||
        [];

      const list = Array.isArray(rawList)
        ? rawList.map((item) => ({
            title: item.title || item.name || 'Judul Anime',
            slug: item.animeId || item.slug || item.id || '',
            poster: item.poster || item.thumb || item.image || '',
            episode: item.episodes || item.current_episode || 'Ongoing',
            releaseDay: item.releaseDay || item.release_day || 'Update Mingguan',
            score: item.score || item.rating || 'N/A'
          }))
        : [];

      return res.status(200).json({ success: true, data: list });
    }

    // 2. PENCARIAN ANIME
    if (type === 'search') {
      const data = await fetchWithFallback([
        `${API_SOURCES[0]}/search?q=${encodeURIComponent(q)}`,
        `${API_SOURCES[1]}/search/${encodeURIComponent(q)}`
      ]);

      const rawList = data?.data?.animeList || data?.data || [];
      const list = Array.isArray(rawList)
        ? rawList.map((item) => ({
            title: item.title || 'Judul Anime',
            slug: item.animeId || item.slug || '',
            poster: item.poster || item.thumb || '',
            episode: item.status || 'Sub Indo',
            releaseDay: item.genres ? item.genres.map((g) => g.title || g).join(', ') : 'Anime',
            score: item.score || 'N/A'
          }))
        : [];

      return res.status(200).json({ success: true, data: list });
    }

    // 3. DETAIL ANIME & DAFTAR EPISODE
    if (type === 'detail' && slug) {
      const data = await fetchWithFallback([
        `${API_SOURCES[0]}/anime/${encodeURIComponent(slug)}`,
        `${API_SOURCES[1]}/anime/${encodeURIComponent(slug)}`
      ]);

      const detail = data?.data || {};
      const episodes = (detail.episodeList || detail.episode_lists || []).map((e) => ({
        title: e.title || e.episode || 'Episode',
        slug: e.episodeId || e.slug || ''
      }));

      return res.status(200).json({
        success: true,
        data: {
          title: detail.title || slug,
          poster: detail.poster || detail.thumb || '',
          synopsis: Array.isArray(detail.synopsis?.paragraphs)
            ? detail.synopsis.paragraphs.join('\n\n')
            : detail.synopsis || 'Sinopsis tersedia di halaman episode.',
          score: detail.score || detail.rating || '-',
          status: detail.status || 'Ongoing',
          studio: detail.studios || detail.studio || '-',
          episodes
        }
      });
    }

    // 4. STREAMING EPISODE
    if (type === 'episode' && ep) {
      const data = await fetchWithFallback([
        `${API_SOURCES[0]}/episode/${encodeURIComponent(ep)}`,
        `${API_SOURCES[1]}/episode/${encodeURIComponent(ep)}`
      ]);

      const epData = data?.data || {};
      return res.status(200).json({
        success: true,
        data: {
          title: epData.title || ep,
          streamUrl: epData.defaultStreamingUrl || epData.stream_url || ''
        }
      });
    }

    return res.status(400).json({ success: false, error: 'Parameter tidak valid.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}
