"""
WebXR Benchmark Statistical Analysis & Chart Generator
Reads raw CSV files from ../results/ and outputs:
  1. summary_table.csv (Median, IQR, P95, P99, 1% Low FPS, 0.1% Low FPS, Miss%, Stutter%, Spikes)
  2. chart_1_frametime_timeline.png (Δt over 60s with 13.89ms budget line)
  3. chart_2_percentiles_t1_t3.png (Median/P95/P99 & 1% Low FPS across T1–T3)
  4. chart_3_breaking_point_t4.png (Object Count vs P95 Δt with 13.89ms threshold)
  5. chart_4_startup_t0.png (Cold/Warm load time & transfer size)
"""
import glob
import os
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt

RESULTS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'results'))
OUT_DIR = os.path.join(RESULTS_DIR, 'charts')
os.makedirs(OUT_DIR, exist_ok=True)


def compute_run_metrics(df):
    dt = df['dt_ms'].to_numpy(dtype=float)
    n = len(dt)
    target_hz = float(df['target_hz'].iloc[0]) if 'target_hz' in df.columns else 72.0
    budget = 1000.0 / target_hz

    s = np.sort(dt)
    top1 = max(1, int(np.ceil(n * 0.01)))
    top01 = max(1, int(np.ceil(n * 0.001)))

    return {
        'engine': df['engine'].iloc[0],
        'profile': df['profile'].iloc[0],
        'pair_id': int(df['pair_id'].iloc[0]),
        'target_hz': target_hz,
        'samples': n,
        'avg_fps': 1000.0 / np.mean(dt),
        'median_dt_ms': np.percentile(dt, 50),
        'p95_dt_ms': np.percentile(dt, 95),
        'p99_dt_ms': np.percentile(dt, 99),
        'iqr_dt_ms': np.percentile(dt, 75) - np.percentile(dt, 25),
        'low_1pct_fps': 1000.0 / np.mean(s[-top1:]),
        'low_01pct_fps': 1000.0 / np.mean(s[-top01:]),
        'budget_miss_pct': np.mean(dt > budget * 1.15) * 100.0,
        'severe_stutter_pct': np.mean(dt > budget * 1.50) * 100.0,
        'gc_spikes': int(np.sum(dt > budget * 2.00)),
    }


def main():
    bench_files = sorted(glob.glob(os.path.join(RESULTS_DIR, 'bench_*.csv')))
    startup_files = sorted(glob.glob(os.path.join(RESULTS_DIR, 'startup_*.csv')))

    if not bench_files and not startup_files:
        print(f'No CSV files found in {RESULTS_DIR}. Run tests on Meta Quest 3S first.')
        return

    if bench_files:
        runs = []
        raw_dfs = {}
        for f in bench_files:
            df = pd.read_csv(f)
            if len(df) == 0:
                continue
            m = compute_run_metrics(df)
            runs.append(m)
            key = (m['engine'], m['profile'])
            if key not in raw_dfs:
                raw_dfs[key] = df

        summary_df = pd.DataFrame(runs)
        agg = summary_df.groupby(['profile', 'engine']).agg(
            runs=('pair_id', 'count'),
            avg_fps_med=('avg_fps', 'median'),
            median_dt_med=('median_dt_ms', 'median'),
            p95_dt_med=('p95_dt_ms', 'median'),
            p99_dt_med=('p99_dt_ms', 'median'),
            low_1pct_med=('low_1pct_fps', 'median'),
            miss_pct_med=('budget_miss_pct', 'median'),
            spikes_med=('gc_spikes', 'median'),
        ).reset_index()

        out_csv = os.path.join(OUT_DIR, 'summary_table.csv')
        agg.to_csv(out_csv, index=False)
        print('Saved summary:', out_csv)
        print(agg.to_string(index=False))

        # Chart 1: Frame-time timeline (T2 preferred, fallback to first available)
        target_prof = 'T2' if ('aframe', 'T2') in raw_dfs or ('unity', 'T2') in raw_dfs else summary_df['profile'].iloc[0]
        plt.figure(figsize=(10, 4.5))
        for eng, col in [('unity', '#2563eb'), ('aframe', '#f97316')]:
            if (eng, target_prof) in raw_dfs:
                d = raw_dfs[(eng, target_prof)]
                plt.plot(d['elapsed_ms'] / 1000.0, d['dt_ms'], label=eng.upper(), alpha=0.8, linewidth=0.9, color=col)
        plt.axhline(13.89, color='#dc2626', linestyle='--', linewidth=1.2, label='72 Hz Budget (13.89 ms)')
        plt.title(f'Frame-Time Timeline ({target_prof}, Meta Quest 3S)')
        plt.xlabel('Time (s)')
        plt.ylabel('Frame Time Δt (ms)')
        plt.legend()
        plt.grid(alpha=0.3)
        plt.tight_layout()
        plt.savefig(os.path.join(OUT_DIR, 'chart_1_frametime_timeline.png'), dpi=160)
        plt.close()

        # Chart 2: P95 Δt across T1–T3
        t13 = agg[agg['profile'].isin(['T1', 'T2', 'T3'])]
        if not t13.empty:
            piv = t13.pivot(index='profile', columns='engine', values='p95_dt_med')
            ax = piv.plot(kind='bar', figsize=(8, 4.5), color=['#f97316', '#2563eb'])
            ax.axhline(13.89, color='#dc2626', linestyle='--', linewidth=1.2, label='72 Hz Budget')
            ax.set_title('P95 Frame Time (ms) — T1, T2, T3 (Lower is Better)')
            ax.set_ylabel('P95 Δt (ms)')
            ax.grid(axis='y', alpha=0.3)
            plt.tight_layout()
            plt.savefig(os.path.join(OUT_DIR, 'chart_2_percentiles_t1_t3.png'), dpi=160)
            plt.close()

        # Chart 3: T4 Breaking-Point Curve
        if ('aframe', 'T4') in raw_dfs or ('unity', 'T4') in raw_dfs:
            plt.figure(figsize=(9, 4.5))
            for eng, col in [('unity', '#2563eb'), ('aframe', '#f97316')]:
                if (eng, 'T4') in raw_dfs:
                    d = raw_dfs[(eng, 'T4')]
                    step_p95 = d.groupby('active_objects')['dt_ms'].quantile(0.95)
                    plt.plot(step_p95.index, step_p95.values, marker='o', label=eng.upper(), color=col)
            plt.axhline(13.89, color='#dc2626', linestyle='--', linewidth=1.2, label='72 Hz Budget (13.89 ms)')
            plt.title('T4 Breaking-Point Scaling Curve (Meta Quest 3S)')
            plt.xlabel('Active Objects')
            plt.ylabel('P95 Frame Time Δt (ms)')
            plt.legend()
            plt.grid(alpha=0.3)
            plt.tight_layout()
            plt.savefig(os.path.join(OUT_DIR, 'chart_3_breaking_point_t4.png'), dpi=160)
            plt.close()

    if startup_files:
        sdfs = [pd.read_csv(f) for f in startup_files]
        sdf = pd.concat(sdfs, ignore_index=True)
        sagg = sdf.groupby('engine')[['transfer_mb', 'ttfr_sec', 'ttxr_sec']].median()
        sagg.to_csv(os.path.join(OUT_DIR, 'startup_summary.csv'))
        ax = sagg[['ttfr_sec', 'ttxr_sec']].plot(kind='bar', figsize=(7, 4.2))
        ax.set_title('T0 Startup Time: TTFR & TTXR (s) — Lower is Better')
        ax.set_ylabel('Seconds')
        ax.grid(axis='y', alpha=0.3)
        plt.tight_layout()
        plt.savefig(os.path.join(OUT_DIR, 'chart_4_startup_t0.png'), dpi=160)
        plt.close()

    print('All charts saved to:', OUT_DIR)


if __name__ == '__main__':
    main()
