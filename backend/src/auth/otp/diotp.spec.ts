import { ServiceUnavailableException } from '@nestjs/common';
import { OtpService } from './otp.service';
import { DevMockOtpProvider } from './providers/dev-mock.provider';
import { DiOtpProvider } from './providers/diotp.provider';
import { Fast2SmsOtpProvider } from './providers/fast2sms.provider';
import { Msg91OtpProvider } from './providers/msg91.provider';

describe('DiOTP SMS verification', () => {
  const phone = '9876543210';
  const challengeId = 'diotp-challenge';
  const sendUrl = 'https://api-diotp.diorbit.com/v1/otp/send';
  const verifyUrl = 'https://api-diotp.diorbit.com/v1/otp/verify';
  let fetchMock: jest.SpyInstance;
  let otpService: OtpService;

  const sendResponse = () => new Response(JSON.stringify({
    request_id: challengeId,
    expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
  }));

  beforeEach(() => {
    jest.replaceProperty(process, 'env', { ...process.env, DIOTP_API_KEY: 'unit-test-key' });
    fetchMock = jest.spyOn(global, 'fetch');
    otpService = new OtpService(
      new Fast2SmsOtpProvider(), new Msg91OtpProvider(), new DevMockOtpProvider(), new DiOtpProvider(),
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('sends a six-digit signup OTP and uses the returned challenge once for the same phone', async () => {
    fetchMock.mockResolvedValueOnce(sendResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({ request_id: challengeId, verified: true })));

    const result = await otpService.send(`+91 ${phone}`, 'REGISTER');
    expect(result).toEqual({ success: true, message: 'Verification code sent successfully' });
    expect(fetchMock).toHaveBeenNthCalledWith(1, sendUrl, expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer unit-test-key', 'Idempotency-Key': expect.any(String) }),
      body: JSON.stringify({ to: phone, country_code: 91, channel: 'sms', digits: 6, purpose: 'signup' }),
    }));

    await expect(otpService.verify('9123456789', 'REGISTER', '045678')).rejects.toThrow('No verification code requested');
    await expect(otpService.verify(phone, 'REGISTER', '045678')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(2, verifyUrl, expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ request_id: challengeId, code: '045678' }),
    }));
    await expect(otpService.verify(phone, 'REGISTER', '045678')).rejects.toThrow('No verification code requested');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid code and fails closed on an unconfirmed verification', async () => {
    fetchMock.mockResolvedValueOnce(sendResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'invalid_code' } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ request_id: challengeId, verified: false })));

    await otpService.send(phone, 'LOGIN');
    await expect(otpService.verify(phone, 'LOGIN', '123456')).rejects.toThrow('Incorrect verification code');
    await expect(otpService.verify(phone, 'LOGIN', '123456')).rejects.toThrow(ServiceUnavailableException);
  });

  it('prevents concurrent sends and releases the phone after a network failure', async () => {
    let failSend: (reason: Error) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((_, reject) => { failSend = reject; }))
      .mockResolvedValueOnce(sendResponse());

    const firstSend = otpService.send(phone, 'LOGIN');
    const failed = expect(firstSend).rejects.toThrow(ServiceUnavailableException);
    await expect(otpService.send(phone, 'LOGIN')).rejects.toThrow('already in progress');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    failSend(new Error('timeout'));
    await failed;

    await expect(otpService.send(phone, 'LOGIN')).resolves.toMatchObject({ success: true });
    await expect(otpService.send(phone, 'LOGIN')).rejects.toThrow('wait 60 seconds');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
