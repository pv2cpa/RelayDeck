#nullable enable
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Windows.Media.Control;
using Windows.Storage.Streams;
using Session = Windows.Media.Control.GlobalSystemMediaTransportControlsSession;
using Manager = Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager;

Console.OutputEncoding = new UTF8Encoding(false);
using var stop = new CancellationTokenSource();
var manager = await Manager.RequestAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(5));
using var bridge = new MediaBridge(manager);
var monitor = bridge.MonitorAsync(stop.Token);
// Console.ReadLineAsync may block synchronously when stdin is redirected.
var commands = Task.Run(async () =>
{
    while (Console.ReadLine() is { } line) await bridge.ControlAsync(line);
});
var finished = await Task.WhenAny(commands, monitor);
stop.Cancel();
await finished;
try { await monitor; }
catch (OperationCanceledException) when (stop.IsCancellationRequested) { }

sealed class MediaBridge : IDisposable
{
    readonly Manager manager;
    readonly Channel<bool> changes = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite, SingleReader = true });
    Session? session;
    string? lastSignature, lastArt;
    DateTime retryArt;
    static readonly TimeSpan Timeout = TimeSpan.FromSeconds(3);

    public MediaBridge(Manager source)
    {
        manager = source;
        manager.CurrentSessionChanged += SessionChanged;
        manager.SessionsChanged += SessionsChanged;
        Wake();
    }

    void Wake() => changes.Writer.TryWrite(true);
    void SessionChanged(Manager _, CurrentSessionChangedEventArgs e) => Wake();
    void SessionsChanged(Manager _, SessionsChangedEventArgs e) => Wake();
    void PlaybackChanged(Session _, PlaybackInfoChangedEventArgs e) => Wake();
    void TimelineChanged(Session _, TimelinePropertiesChangedEventArgs e) => Wake();
    void MetadataChanged(Session _, MediaPropertiesChangedEventArgs e) => Wake();

    void Bind(Session? next)
    {
        if (ReferenceEquals(session, next)) return;
        if (session != null)
        {
            session.PlaybackInfoChanged -= PlaybackChanged;
            session.TimelinePropertiesChanged -= TimelineChanged;
            session.MediaPropertiesChanged -= MetadataChanged;
        }
        session = next;
        lastArt = null;
        if (next == null) return;
        next.PlaybackInfoChanged += PlaybackChanged;
        next.TimelinePropertiesChanged += TimelineChanged;
        next.MediaPropertiesChanged += MetadataChanged;
    }

    public void Dispose()
    {
        manager.CurrentSessionChanged -= SessionChanged;
        manager.SessionsChanged -= SessionsChanged;
        Bind(null);
        changes.Writer.TryComplete();
    }

    static void Send(object obj) => Console.WriteLine(JsonSerializer.Serialize(obj));

    public async Task ControlAsync(string cmd)
    {
        try
        {
            if (cmd is "volume:get" or "volume:up" or "volume:down")
            {
                var audio = AudioVolume.Adjust(cmd == "volume:up" ? 5 : cmd == "volume:down" ? -5 : 0);
                Send(new { type = "volume", available = true, level = audio.Level, muted = audio.Muted });
                return;
            }
            var current = manager.GetCurrentSession();
            if (current == null) return;
            var action = cmd switch
            {
                "playpause" => current.TryTogglePlayPauseAsync(),
                "next" => current.TrySkipNextAsync(),
                "prev" => current.TrySkipPreviousAsync(),
                _ => null
            };
            if (action != null) await action.AsTask().WaitAsync(Timeout);
            Wake();
        }
        catch (Exception ex)
        {
            if (cmd.StartsWith("volume:")) Send(new { type = "volume", available = false });
            Console.Error.WriteLine($"Control unavailable ({ex.GetType().Name})");
        }
    }

    public async Task MonitorAsync(CancellationToken stop)
    {
        int failures = 0;
        while (!stop.IsCancellationRequested)
        {
            // Keep a slow reconciliation pass for apps that omit WinRT events.
            using var due = CancellationTokenSource.CreateLinkedTokenSource(stop);
            due.CancelAfter(TimeSpan.FromSeconds(failures > 0 ? 2 : 15));
            try { await changes.Reader.ReadAsync(due.Token); }
            catch (OperationCanceledException) when (!stop.IsCancellationRequested) { }
            await Task.Delay(45, stop);
            changes.Reader.TryRead(out _);
            try
            {
                Bind(manager.GetCurrentSession());
                await ReportAsync(stop);
                failures = 0;
            }
            catch (Exception ex) when (!stop.IsCancellationRequested)
            {
                Console.Error.WriteLine($"Media read unavailable ({ex.GetType().Name})");
                if (++failures >= 4) throw;
            }
        }
    }

    static async Task<string?> ArtworkAsync(IRandomAccessStreamReference reference, CancellationToken stop)
    {
        using var input = await reference.OpenReadAsync().AsTask(stop).WaitAsync(Timeout, stop);
        if (input.Size is 0 or > 3145728) return null;
        using var reader = new DataReader(input);
        var bytes = new byte[(int)input.Size];
        if (await reader.LoadAsync((uint)bytes.Length).AsTask(stop).WaitAsync(Timeout, stop) != bytes.Length)
            return null;
        reader.ReadBytes(bytes);
        var mime = input.ContentType is "image/jpeg" or "image/webp" ? input.ContentType : "image/png";
        return $"data:{mime};base64,{Convert.ToBase64String(bytes)}";
    }

    async Task ReportAsync(CancellationToken stop)
    {
        var current = session;
        if (current == null)
        {
            if (lastSignature != "") Send(new { type = "media", active = false, art = (string?)null });
            lastSignature = "";
            return;
        }
        var props = await current.TryGetMediaPropertiesAsync().AsTask(stop).WaitAsync(Timeout, stop);
        var playback = current.GetPlaybackInfo();
        var timeline = current.GetTimelineProperties();
        var app = current.SourceAppUserModelId;
        var key = $"{app}|{props.Title}|{props.Artist}";
        var playing = playback.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
        var position = timeline.Position.TotalSeconds;
        if (playing && timeline.LastUpdatedTime.Year > 2000)
            position += Math.Max(0, (DateTimeOffset.UtcNow - timeline.LastUpdatedTime).TotalSeconds);
        var duration = Math.Round(timeline.EndTime.TotalSeconds, 1);
        position = Math.Round(Math.Clamp(position, 0, duration > 0 ? duration : double.MaxValue), 1);
        var artKey = $"{key}|{props.AlbumTitle}|{props.Thumbnail != null}";
        var signature = $"{artKey}|{playback.PlaybackStatus}|{duration}|{(playing ? Math.Floor(position / 5) : position)}";
        if (signature == lastSignature && DateTime.UtcNow < retryArt) return;
        var data = new Dictionary<string, object?>
        {
            ["type"] = "media", ["active"] = true, ["app"] = app, ["key"] = key,
            ["title"] = props.Title, ["artist"] = props.Artist, ["album"] = props.AlbumTitle,
            ["status"] = playback.PlaybackStatus.ToString(), ["duration"] = duration, ["position"] = position
        };
        if (lastArt != artKey || DateTime.UtcNow >= retryArt)
        {
            string? art = null;
            if (props.Thumbnail != null)
            {
                try { art = await ArtworkAsync(props.Thumbnail, stop); }
                catch (Exception ex) when (!stop.IsCancellationRequested)
                {
                    Console.Error.WriteLine($"Thumbnail unavailable ({ex.GetType().Name})");
                }
            }
            data["art"] = art;
            retryArt = art == null && props.Thumbnail != null ? DateTime.UtcNow.AddSeconds(10) : DateTime.MaxValue;
            lastArt = artKey;
        }
        Send(data);
        lastSignature = signature;
    }
}
